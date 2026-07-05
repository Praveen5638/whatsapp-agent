require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path = require('path');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

// Setup Middleware
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Session Management
app.use(session({
  secret: 'whatsapp-ai-agent-secret-key-12345',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 24 } // 24 hours
}));

// Share session data with EJS templates
app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  res.locals.business = req.session.business || null;
  res.locals.error = req.session.error || null;
  res.locals.success = req.session.success || null;
  // Clear flash messages
  req.session.error = null;
  req.session.success = null;
  next();
});

// Authentication Guards
const requireAuth = (req, res, next) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  next();
};

const requireSuperAdmin = (req, res, next) => {
  if (!req.session.user || req.session.user.role !== 'super_admin') {
    return res.redirect('/dashboard');
  }
  next();
};

const requireBusinessOwner = (req, res, next) => {
  if (!req.session.user || req.session.user.role !== 'business_owner') {
    if (req.session.user && req.session.user.role === 'super_admin') {
      return res.redirect('/admin');
    }
    return res.redirect('/login');
  }
  next();
};

const requireOnboarded = (req, res, next) => {
  if (!req.session.user.business_id) {
    return res.redirect('/onboarding');
  }
  next();
};

// ==========================================
// WORKFLOW HELPER: update_analytics
// ==========================================
async function updateAnalytics(business_id, { conversations = 0, leads = 0, bookings = 0, converted_leads = 0, ai_responses = 0, human_responses = 0 }) {
  const today = new Date().toISOString().split('T')[0];
  try {
    // 1. Check if analytics record exists for today + business_id
    const record = await db.get(
      "SELECT id FROM Analytics WHERE business_id = ? AND date = ?",
      [business_id, today]
    );

    if (record) {
      // Update existing record
      await db.run(
        `UPDATE Analytics 
         SET total_conversations = total_conversations + ?, 
             total_leads = total_leads + ?, 
             total_bookings = total_bookings + ?, 
             converted_leads = converted_leads + ?,
             ai_responses = ai_responses + ?, 
             human_responses = human_responses + ?
         WHERE id = ?`,
        [conversations, leads, bookings, converted_leads, ai_responses, human_responses, record.id]
      );
    } else {
      // Insert new record
      await db.run(
        `INSERT INTO Analytics (business_id, date, total_conversations, total_leads, total_bookings, converted_leads, ai_responses, human_responses) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [business_id, today, conversations, leads, bookings, converted_leads, ai_responses, human_responses]
      );
    }

    // 2. Update Subscription conversation limits
    if (conversations > 0) {
      await db.run(
        "UPDATE Subscriptions SET conversations_used = conversations_used + 1 WHERE business_id = ? AND status = 'active'",
        [business_id]
      );

      // Check if conversation limit reached
      const sub = await db.get("SELECT conversation_limit, conversations_used FROM Subscriptions WHERE business_id = ? AND status = 'active'", [business_id]);
      if (sub && sub.conversations_used >= sub.conversation_limit) {
        // Insert system alert conversation message
        await db.run(
          `INSERT INTO Conversations (business_id, customer_phone, message_from, message_text, message_type, is_ai_response) 
           VALUES (?, 'SYSTEM', 'agent', 'You have reached your plan limit. Please upgrade to continue.', 'text', 0)`,
          [business_id]
        );
      }
    }
  } catch (err) {
    console.error('Error updating analytics:', err);
  }
}

// ==========================================
// WORKFLOW HELPER: run_sandbox_ai
// ==========================================
async function runSandboxAI(business_id, customer_phone, customer_name, message_text) {
  try {
    // 1. Check if Subscription is active and within limit
    const sub = await db.get("SELECT status, conversation_limit, conversations_used FROM Subscriptions WHERE business_id = ? AND status = 'active'", [business_id]);
    if (sub && sub.conversations_used >= sub.conversation_limit) {
      return "System Error: The business has exceeded its plan limit. AI Auto-response is paused. Please upgrade settings.";
    }

    // 2. Check Live Chat Session configuration (pause AI rules)
    const sessionRecord = await db.get(
      "SELECT mode, is_ai_paused FROM Live_Chat_Sessions WHERE business_id = ? AND customer_phone = ? AND status = 'active'",
      [business_id, customer_phone]
    );
    if (sessionRecord && (sessionRecord.mode === 'human_only' || sessionRecord.is_ai_paused)) {
      return null; // AI paused, let human handler deal with it
    }

    // 3. Load Agent Prompt & Business Settings
    const agent = await db.get("SELECT * FROM AI_Agents WHERE business_id = ?", [business_id]);
    const business = await db.get("SELECT * FROM Businesses WHERE id = ?", [business_id]);

    const agent_name = agent ? agent.agent_name : "AI Assistant";
    const business_name = business ? business.business_name : "our business";
    const style = agent ? agent.response_style : "professional";
    const emoji = agent ? agent.emoji_enabled : true;

    // --- GEMINI AI INTEGRATION PATH ---
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      try {
        // Load additional database context
        const faqs = await db.all("SELECT * FROM FAQs WHERE business_id = ? AND is_active = 1", [business_id]);
        const products = await db.all("SELECT * FROM Products WHERE business_id = ? AND availability = 'available'", [business_id]);
        const files = await db.all("SELECT * FROM Knowledge_Files WHERE business_id = ? AND status = 'indexed'", [business_id]);
        
        // Fetch up to 10 recent messages for conversation context
        const recentMessages = await db.all(
          "SELECT message_from, message_text FROM Conversations WHERE business_id = ? AND customer_phone = ? AND customer_phone != 'SYSTEM' ORDER BY created_at DESC LIMIT 10",
          [business_id, customer_phone]
        );

        // Build chronological message history for Gemini (excluding the current user message we'll append last)
        let history = [];
        if (recentMessages && recentMessages.length > 0) {
          // Index 0 is the current message we just inserted. Slice it out to get past history.
          const pastMessages = recentMessages.slice(1).reverse();
          for (const msg of pastMessages) {
            const role = msg.message_from === 'customer' ? 'user' : 'model';
            history.push({
              role: role,
              parts: [{ text: msg.message_text }]
            });
          }
        }
        // Append the current message
        history.push({
          role: 'user',
          parts: [{ text: message_text }]
        });

        // Build robust System Prompt
        const systemPrompt = `You are a helpful AI assistant for a business.
Here are the business details:
- Name: ${business_name}
- Type: ${business ? business.business_type : 'Other'}
- Working Hours: ${business ? business.working_hours : 'Not specified'}
- Timezone: ${business ? business.timezone : 'UTC'}

Your Agent Settings:
- Agent Name: ${agent_name}
- Primary Goal: ${agent ? agent.agent_goal : 'support_customers'}
- Tone/Response Style: ${style}
- Operating Language: ${agent ? agent.language : 'English'}
- Include Emojis: ${emoji ? 'Yes, use appropriate emojis' : 'No emojis allowed'}
- Answer Length: ${agent ? agent.reply_length : 'medium'} (short means 1-2 sentences, medium means a paragraph, long means detailed list-friendly answers)

Custom Instructions / Persona Rules:
${agent && agent.system_prompt ? agent.system_prompt : 'No additional custom instructions.'}

Here is the knowledge base available to answer queries:
---
FAQs:
${faqs.map(f => `Q: ${f.question}\nA: ${f.answer}`).join('\n\n')}

Products Catalog:
${products.map(p => `Product: ${p.product_name}\nDescription: ${p.description || 'No description'}\nPrice: INR ${p.price}\nCategory: ${p.category || 'N/A'}\nAvailability: ${p.availability}`).join('\n\n')}

Knowledge base documents:
${files.map(f => `Document [${f.file_name}]:\n${f.file_content || 'No content'}`).join('\n\n')}
---

Instructions:
1. Only answer based on the business details, FAQs, Products, and Knowledge documents provided above.
2. If you do not know the answer, politely state that you don't know or ask the user to contact customer support. Do not make up information.
3. Adhere strictly to the requested Tone/Response Style and Language.
4. If Emojis are disabled, do NOT use any emojis.
5. Adhere to the requested Answer Length limit.
6. Adopt the Agent Name "${agent_name}" in your replies where appropriate.
`;

        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            contents: history,
            systemInstruction: {
              parts: [{ text: systemPrompt }]
            },
            generationConfig: {
              temperature: 0.7,
              maxOutputTokens: agent && agent.reply_length === 'short' ? 100 : agent && agent.reply_length === 'medium' ? 250 : 800
            }
          })
        });

        if (!response.ok) {
          const errText = await response.text();
          console.error('Gemini API returned error status:', response.status, errText);
          throw new Error(`Gemini API error: ${response.status}`);
        }

        const data = await response.json();
        if (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0].text) {
          return data.candidates[0].content.parts[0].text.trim();
        } else {
          console.error('Unexpected Gemini response format:', JSON.stringify(data));
          throw new Error('Invalid Gemini response format');
        }
      } catch (geminiErr) {
        console.error('Error calling Gemini API, falling back to rule-based matcher:', geminiErr);
        // Let it fall back to the rule-based matcher below
      }
    }

    // --- FALLBACK RULE-BASED MATCHING PATH ---
    const lowerMsg = message_text.toLowerCase();

    // STEP 1 - Basic conversation handling
    if (lowerMsg.includes("hello") || lowerMsg.includes("hi") || lowerMsg.includes("hey")) {
      return `Hello! I'm ${agent_name}. How can I help you today?` + (emoji ? " 😊" : "");
    }
    
    if (lowerMsg.includes("your name") || lowerMsg.includes("who are you") || lowerMsg.includes("what are you")) {
      return `I'm ${agent_name}, your ${business_name} assistant. I'm here to help you with any questions!` + (emoji ? " 👍" : "");
    }

    if (lowerMsg.includes("bye") || lowerMsg.includes("goodbye") || lowerMsg.includes("thank you") || lowerMsg.includes("thanks")) {
      return `Thank you for reaching out to ${business_name}! Feel free to contact us anytime. Have a great day!` + (emoji ? " ✨" : "");
    }

    // STEP 2 - FAQ keyword matching (fixed)
    const faqs = await db.all("SELECT * FROM FAQs WHERE business_id = ? AND is_active = 1", [business_id]);
    for (const faq of faqs) {
      if (faq.keywords) {
        const kwList = faq.keywords.split(',').map(k => k.trim().toLowerCase());
        for (const kw of kwList) {
          if (kw && lowerMsg.includes(kw)) {
            return faq.answer + (emoji ? ' 😊' : '');
          }
        }
      }
      if (lowerMsg.includes(faq.question.toLowerCase())) {
        return faq.answer + (emoji ? ' 👍' : '');
      }
    }

    // STEP 3 - Product matching
    const products = await db.all("SELECT * FROM Products WHERE business_id = ? AND availability = 'available'", [business_id]);
    for (const p of products) {
      if (lowerMsg.includes(p.product_name.toLowerCase())) {
        return `Yes! We have ${p.product_name}. Price: ₹${p.price}. ${p.description || ''}. Available: ${p.availability}` + (emoji ? ' 🏷️' : '');
      }
    }

    // STEP 4 - Payment keywords
    if (lowerMsg.includes("pay") || lowerMsg.includes("payment") || lowerMsg.includes("upi") || lowerMsg.includes("price") || lowerMsg.includes("cost") || lowerMsg.includes("fees") || lowerMsg.includes("charge") || lowerMsg.includes("how much")) {
      const payment = await db.get("SELECT * FROM Payment_Settings WHERE business_id = ?", [business_id]);
      if (payment && (payment.upi_id || payment.payment_link || payment.bank_account_number || payment.payment_instructions)) {
        let paymentText = payment.payment_instructions || 'Here are our payment options:';
        if (payment.upi_id) paymentText += `\n- UPI ID: ${payment.upi_id}`;
        if (payment.payment_link) paymentText += `\n- Link: ${payment.payment_link}`;
        if (payment.bank_account_number) paymentText += `\n- Bank: ${payment.bank_account_name}, Account Number: ${payment.bank_account_number}, IFSC: ${payment.bank_ifsc}`;
        if (payment.cod_available) paymentText += `\n- Cash on Delivery (COD) is available!`;
        return paymentText;
      } else {
        return "Please contact us directly for payment information.";
      }
    }

    // STEP 5 - Knowledge base
    const files = await db.all("SELECT * FROM Knowledge_Files WHERE business_id = ? AND status = 'indexed'", [business_id]);
    if (files && files.length > 0) {
      let matchedContent = "We have registered documents addressing matching details in our workspace repository.";
      for (const file of files) {
        if (file.file_content) {
          const lines = file.file_content.split(/[.\n]/);
          for (const line of lines) {
            if (line.toLowerCase().includes(lowerMsg) && lowerMsg.length > 3) {
              matchedContent = line.trim();
              break;
            }
          }
        }
        if (matchedContent !== "We have registered documents addressing matching details in our workspace repository.") {
          break;
        }
      }
      return `Based on our information: ${matchedContent}` + (emoji ? ' 📖' : '');
    }

    // STEP 6 - Default fallback
    let fallbackReply = "Thank you for your message. Our team will get back to you shortly.";
    if (style === 'friendly') {
      fallbackReply = "Hey! Great question! Let me help you with that. Could you tell me more?";
    } else if (style === 'formal') {
      fallbackReply = "We acknowledge your query and will respond at the earliest.";
    } else if (style === 'sales_focused') {
      fallbackReply = "Great! I'd love to help you with that. Can I get your phone number so we can discuss further?";
    } else if (style === 'casual') {
      fallbackReply = "Sure thing! What exactly did you need help with?";
    }

    return fallbackReply;
  } catch (err) {
    console.error('Error running sandbox simulator:', err);
    return "Thank you for your message. We are processing your request.";
  }
}


// ==========================================
// AUTHENTICATION ROUTES (Phase 1)
// ==========================================

app.get('/', (req, res) => {
  res.redirect('/login');
});

// GET /login
app.get('/login', (req, res) => {
  if (req.session.user) {
    if (req.session.user.role === 'super_admin') return res.redirect('/admin');
    if (!req.session.user.business_id) return res.redirect('/onboarding');
    return res.redirect('/dashboard');
  }
  res.render('login');
});

// POST /auth/login
app.post('/auth/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const user = await db.get("SELECT * FROM Users WHERE email = ? AND is_active = 1", [email]);
    if (!user || user.password !== password) {
      req.session.error = "Invalid email or password.";
      return res.redirect('/login');
    }

    // Set User Session
    req.session.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      business_id: user.business_id
    };

    // Load business context if business_id exists
    if (user.business_id) {
      const biz = await db.get("SELECT * FROM Businesses WHERE id = ?", [user.business_id]);
      req.session.business = biz;
    }

    // Routing redirects
    if (user.role === 'super_admin') {
      return res.redirect('/admin');
    } else if (user.role === 'business_owner') {
      if (!user.business_id) {
        return res.redirect('/onboarding');
      } else {
        return res.redirect('/dashboard');
      }
    }
  } catch (err) {
    console.error(err);
    req.session.error = "An error occurred during login.";
    res.redirect('/login');
  }
});

// GET /signup
app.get('/signup', (req, res) => {
  res.render('signup');
});

// POST /auth/signup
app.post('/auth/signup', async (req, res) => {
  const { name, email, password } = req.body;
  try {
    const existing = await db.get("SELECT id FROM Users WHERE email = ?", [email]);
    if (existing) {
      req.session.error = "Email address is already in use.";
      return res.redirect('/signup');
    }

    await db.run(
      "INSERT INTO Users (name, email, password, role) VALUES (?, ?, ?, 'business_owner')",
      [name, email, password]
    );

    req.session.success = "Account created successfully! Please login.";
    res.redirect('/login');
  } catch (err) {
    console.error(err);
    req.session.error = "An error occurred during signup.";
    res.redirect('/signup');
  }
});

// GET /onboarding
app.get('/onboarding', requireAuth, (req, res) => {
  if (req.session.user.business_id) {
    return res.redirect('/dashboard');
  }
  res.render('onboarding');
});

// POST /onboarding/submit
app.post('/onboarding/submit', requireAuth, async (req, res) => {
  const { business_name, business_type, phone, email, working_hours, timezone } = req.body;
  const user_id = req.session.user.id;

  try {
    // 1. Create Business
    const bizResult = await db.run(
      `INSERT INTO Businesses (business_name, business_type, email, phone, working_hours, timezone, plan) 
       VALUES (?, ?, ?, ?, ?, ?, 'starter')`,
      [business_name, business_type, email, phone, working_hours, timezone]
    );
    const business_id = bizResult.id;

    // 2. Link User to Business
    await db.run("UPDATE Users SET business_id = ? WHERE id = ?", [business_id, user_id]);
    await db.run("UPDATE Businesses SET owner_id = ? WHERE id = ?", [user_id, business_id]);

    // 3. Initialize Subscription (30 days starter plan)
    const startDate = new Date().toISOString().split('T')[0];
    const endDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]; // 30 days
    await db.run(
      `INSERT INTO Subscriptions (business_id, plan_name, status, start_date, end_date, conversation_limit, conversations_used) 
       VALUES (?, 'starter', 'active', ?, ?, 500, 0)`,
      [business_id, startDate, endDate]
    );

    // 4. Initialize Payment & WA config settings defaults
    await db.run("INSERT INTO Payment_Settings (business_id) VALUES (?)", [business_id]);
    await db.run("INSERT INTO WhatsApp_Config (business_id) VALUES (?)", [business_id]);

    // Update current session context
    req.session.user.business_id = business_id;
    req.session.business = await db.get("SELECT * FROM Businesses WHERE id = ?", [business_id]);

    req.session.success = "Onboarding completed successfully!";
    res.redirect('/dashboard');
  } catch (err) {
    console.error(err);
    req.session.error = "An error occurred during onboarding setup.";
    res.redirect('/onboarding');
  }
});

// GET /logout
app.get('/logout', (req, res) => {
  req.session.destroy();
  res.redirect('/login');
});


// ==========================================
// SUPER ADMIN ROUTES (Phase 1 / Step 3)
// ==========================================

// GET /admin
app.get('/admin', requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    // SECTION A - Stats
    const totalBusinesses = (await db.get("SELECT COUNT(*) as cnt FROM Businesses"))?.cnt || 0;
    const activeSubs = (await db.get("SELECT COUNT(*) as cnt FROM Subscriptions WHERE status = 'active'"))?.cnt || 0;
    const totalUsers = (await db.get("SELECT COUNT(*) as cnt FROM Users"))?.cnt || 0;

    // SECTION B - Businesses Table
    const businesses = await db.all("SELECT * FROM Businesses ORDER BY created_at DESC");

    // SECTION C - Subscriptions Table
    const subscriptions = await db.all(
      `SELECT s.*, b.business_name 
       FROM Subscriptions s 
       JOIN Businesses b ON s.business_id = b.id`
    );

    // SECTION D - Platform Analytics
    const totalConversations = (await db.get("SELECT COUNT(*) as cnt FROM Conversations WHERE customer_phone != 'SYSTEM'"))?.cnt || 0;
    const totalLeads = (await db.get("SELECT COUNT(*) as cnt FROM Leads"))?.cnt || 0;
    const totalBookings = (await db.get("SELECT COUNT(*) as cnt FROM Bookings"))?.cnt || 0;

    const planStats = await db.all("SELECT plan, COUNT(*) as count FROM Businesses GROUP BY plan");
    
    const activeBizResult = await db.get(
      `SELECT b.business_name, COUNT(c.id) as chat_count 
       FROM Conversations c
       JOIN Businesses b ON c.business_id = b.id
       WHERE c.customer_phone != 'SYSTEM'
       GROUP BY c.business_id 
       ORDER BY chat_count DESC LIMIT 1`
    );
    const mostActiveBusiness = activeBizResult ? `${activeBizResult.business_name} (${activeBizResult.chat_count} chats)` : 'None yet';

    res.render('admin', {
      stats: { totalBusinesses, activeSubs, totalUsers, totalConversations, totalLeads, totalBookings, mostActiveBusiness },
      businesses,
      subscriptions,
      planStats
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Database error loading admin dashboard.");
  }
});

// POST /admin/business/edit-plan
app.post('/admin/business/edit-plan', requireAuth, requireSuperAdmin, async (req, res) => {
  const { business_id, plan } = req.body;
  try {
    // 1. Update Business Plan
    await db.run("UPDATE Businesses SET plan = ? WHERE id = ?", [plan, business_id]);

    // 2. Update Subscription Limit
    let limit = 500;
    if (plan === 'professional') limit = 2000;
    if (plan === 'business') limit = 99999;

    await db.run(
      `UPDATE Subscriptions 
       SET plan_name = ?, conversation_limit = ? 
       WHERE business_id = ? AND status = 'active'`,
      [plan, limit, business_id]
    );

    req.session.success = "Business plan updated successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating plan.";
  }
  res.redirect('/admin');
});

// POST /admin/business/suspend
app.post('/admin/business/suspend', requireAuth, requireSuperAdmin, async (req, res) => {
  const { business_id, is_active } = req.body;
  try {
    const activeStatus = is_active === '1' ? 1 : 0;
    await db.run("UPDATE Businesses SET is_active = ? WHERE id = ?", [activeStatus, business_id]);
    await db.run("UPDATE Users SET is_active = ? WHERE business_id = ?", [activeStatus, business_id]);
    req.session.success = activeStatus ? "Business activated successfully." : "Business suspended successfully.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error suspending/activating business.";
  }
  res.redirect('/admin');
});

// POST /admin/subscription/cancel
app.post('/admin/subscription/cancel', requireAuth, requireSuperAdmin, async (req, res) => {
  const { subscription_id } = req.body;
  try {
    await db.run("UPDATE Subscriptions SET status = 'cancelled' WHERE id = ?", [subscription_id]);
    req.session.success = "Subscription cancelled successfully.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error cancelling subscription.";
  }
  res.redirect('/admin');
});


// ==========================================
// BUSINESS OWNER ROUTES (Phases 1-6)
// ==========================================

// GET /dashboard
app.get('/dashboard', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    // Fetch stats
    const totalConversations = (await db.get("SELECT COUNT(*) as cnt FROM Conversations WHERE business_id = ? AND customer_phone != 'SYSTEM'", [business_id]))?.cnt || 0;
    const totalLeads = (await db.get("SELECT COUNT(*) as cnt FROM Leads WHERE business_id = ?", [business_id]))?.cnt || 0;
    const totalBookings = (await db.get("SELECT COUNT(*) as cnt FROM Bookings WHERE business_id = ?", [business_id]))?.cnt || 0;
    
    // AI agent setup status
    const agent = await db.get("SELECT * FROM AI_Agents WHERE business_id = ?", [business_id]);
    const whatsapp = await db.get("SELECT * FROM WhatsApp_Config WHERE business_id = ?", [business_id]);
    const sub = await db.get("SELECT * FROM Subscriptions WHERE business_id = ? AND status = 'active'", [business_id]);

    res.render('dashboard', {
      stats: { totalConversations, totalLeads, totalBookings },
      agent,
      whatsapp,
      sub
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Database error loading dashboard.");
  }
});

// GET /agent-config
app.get('/agent-config', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const agent = await db.get("SELECT * FROM AI_Agents WHERE business_id = ?", [business_id]);
    res.render('agent-config', { agent: agent || null });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading agent configuration page.");
  }
});

// POST /agent-config/save
app.post('/agent-config/save', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { agent_name, agent_goal, response_style, language, emoji_enabled, reply_length, system_prompt } = req.body;
  const isEmoji = emoji_enabled === 'on' ? 1 : 0;

  try {
    const existing = await db.get("SELECT id FROM AI_Agents WHERE business_id = ?", [business_id]);
    if (existing) {
      // Update
      await db.run(
        `UPDATE AI_Agents 
         SET agent_name = ?, agent_goal = ?, response_style = ?, language = ?, emoji_enabled = ?, reply_length = ?, system_prompt = ? 
         WHERE business_id = ?`,
        [agent_name, agent_goal, response_style, language, isEmoji, reply_length, system_prompt, business_id]
      );
    } else {
      // Insert
      await db.run(
        `INSERT INTO AI_Agents (business_id, agent_name, agent_goal, response_style, language, emoji_enabled, reply_length, system_prompt) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [business_id, agent_name, agent_goal, response_style, language, isEmoji, reply_length, system_prompt]
      );
    }
    req.session.success = "Agent configuration saved successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error saving agent settings.";
  }
  res.redirect('/agent-config');
});

// GET /whatsapp-connect
app.get('/whatsapp-connect', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    let whatsapp = await db.get("SELECT * FROM WhatsApp_Config WHERE business_id = ?", [business_id]);
    if (!whatsapp) {
      await db.run("INSERT INTO WhatsApp_Config (business_id) VALUES (?)", [business_id]);
      whatsapp = await db.get("SELECT * FROM WhatsApp_Config WHERE business_id = ?", [business_id]);
    }
    res.render('whatsapp-connect', { whatsapp });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading WhatsApp Connect settings.");
  }
});

// POST /whatsapp/connect
app.post('/whatsapp/connect', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { phone_number, whatsapp_api_token } = req.body;
  try {
    const isConnected = phone_number && whatsapp_api_token ? 1 : 0;
    const connTime = isConnected ? new Date().toISOString() : null;

    await db.run(
      `UPDATE WhatsApp_Config 
       SET phone_number = ?, whatsapp_api_token = ?, is_verified = ?, is_connected = ?, connected_at = ?, webhook_url = ?
       WHERE business_id = ?`,
      [phone_number, whatsapp_api_token, isConnected, isConnected, connTime, `https://wa-agent-builder.com/webhooks/whatsapp/${business_id}`, business_id]
    );
    req.session.success = isConnected ? "WhatsApp credentials updated and connected!" : "WhatsApp credentials saved.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating WhatsApp settings.";
  }
  res.redirect('/whatsapp-connect');
});

// GET /sandbox
app.get('/sandbox', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const customers = await db.all(
      "SELECT DISTINCT customer_phone, customer_name FROM Conversations WHERE business_id = ? AND customer_phone != 'SYSTEM'",
      [business_id]
    );
    const selectedPhone = req.query.phone || (customers.length > 0 ? customers[0].customer_phone : null);
    let messages = [];
    if (selectedPhone) {
      messages = await db.all(
        "SELECT * FROM Conversations WHERE business_id = ? AND customer_phone = ? ORDER BY created_at ASC",
        [business_id, selectedPhone]
      );
    }
    res.render('sandbox', { customers, selectedPhone, messages });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading sandbox testing environment.");
  }
});

// POST /sandbox/send
app.post('/sandbox/send', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { customer_phone, customer_name, message_text } = req.body;

  if (!customer_phone || !message_text) {
    req.session.error = "Customer phone and message content cannot be empty.";
    return res.redirect('/sandbox');
  }

  try {
    // 1. Insert Customer Message
    await db.run(
      `INSERT INTO Conversations (business_id, customer_phone, customer_name, message_from, message_text, message_type, is_ai_response) 
       VALUES (?, ?, ?, 'customer', ?, 'text', 0)`,
      [business_id, customer_phone, customer_name || 'Sandbox Customer', message_text]
    );

    // Update Analytics counts
    await updateAnalytics(business_id, { conversations: 1 });

    // 2. Generate Simulated AI Reply
    const aiReply = await runSandboxAI(business_id, customer_phone, customer_name, message_text);

    if (aiReply) {
      // Insert Agent Reply
      await db.run(
        `INSERT INTO Conversations (business_id, customer_phone, customer_name, message_from, message_text, message_type, is_ai_response) 
         VALUES (?, ?, ?, 'agent', ?, 'text', 1)`,
        [business_id, customer_phone, customer_name || 'Sandbox Customer', aiReply]
      );
      // Update Analytics
      await updateAnalytics(business_id, { ai_responses: 1 });
    }
  } catch (err) {
    console.error(err);
    req.session.error = "Error executing message routing simulation.";
  }
  res.redirect(`/sandbox?phone=${customer_phone}`);
});

// GET /knowledge
app.get('/knowledge', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const files = await db.all("SELECT * FROM Knowledge_Files WHERE business_id = ? ORDER BY uploaded_at DESC", [business_id]);
    res.render('knowledge', { files });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading Knowledge Files.");
  }
});

// POST /knowledge/upload
app.post('/knowledge/upload', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { file_name, file_type, file_content } = req.body;
  try {
    // Insert with 'uploading' status
    const result = await db.run(
      `INSERT INTO Knowledge_Files (business_id, file_name, file_type, file_content, status) 
       VALUES (?, ?, ?, ?, 'uploading')`,
      [business_id, file_name, file_type, file_content || '']
    );

    // Simulate Background Indexing Progress workflow
    setTimeout(async () => {
      try {
        await db.run("UPDATE Knowledge_Files SET status = 'indexed' WHERE id = ?", [result.id]);
      } catch (err) {
        console.error('Error in delayed files index simulation:', err);
      }
    }, 2000);

    req.session.success = "File uploaded successfully! Processing search indexing in background...";
  } catch (err) {
    console.error(err);
    req.session.error = "Error adding knowledge file.";
  }
  res.redirect('/knowledge');
});

// POST /knowledge/delete
app.post('/knowledge/delete', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { file_id } = req.body;
  try {
    await db.run("DELETE FROM Knowledge_Files WHERE id = ? AND business_id = ?", [file_id, business_id]);
    req.session.success = "Knowledge file deleted successfully.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error deleting file.";
  }
  res.redirect('/knowledge');
});

// GET /faq
app.get('/faq', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const faqs = await db.all("SELECT * FROM FAQs WHERE business_id = ? ORDER BY created_at DESC", [business_id]);
    res.render('faq', { faqs });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading FAQ list.");
  }
});

// POST /faq/add
app.post('/faq/add', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { question, answer, keywords } = req.body;
  try {
    await db.run(
      "INSERT INTO FAQs (business_id, question, answer, keywords) VALUES (?, ?, ?, ?)",
      [business_id, question, answer, keywords]
    );
    req.session.success = "FAQ question added successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error adding FAQ.";
  }
  res.redirect('/faq');
});

// POST /faq/update
app.post('/faq/update', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { faq_id, question, answer, keywords } = req.body;
  try {
    await db.run(
      `UPDATE FAQs 
       SET question = ?, answer = ?, keywords = ? 
       WHERE id = ? AND business_id = ?`,
      [question, answer, keywords, faq_id, business_id]
    );
    req.session.success = "FAQ question updated successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating FAQ.";
  }
  res.redirect('/faq');
});

// POST /faq/toggle
app.post('/faq/toggle', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { faq_id, is_active } = req.body;
  try {
    const active = is_active === '1' ? 1 : 0;
    await db.run("UPDATE FAQs SET is_active = ? WHERE id = ? AND business_id = ?", [active, faq_id, business_id]);
    req.session.success = "FAQ status updated.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error changing FAQ status.";
  }
  res.redirect('/faq');
});

// POST /faq/delete
app.post('/faq/delete', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { faq_id } = req.body;
  try {
    await db.run("DELETE FROM FAQs WHERE id = ? AND business_id = ?", [faq_id, business_id]);
    req.session.success = "FAQ record deleted.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error deleting FAQ.";
  }
  res.redirect('/faq');
});

// GET /catalog
app.get('/catalog', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const products = await db.all("SELECT * FROM Products WHERE business_id = ? ORDER BY created_at DESC", [business_id]);
    res.render('catalog', { products });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading Product Catalog.");
  }
});

// POST /catalog/add
app.post('/catalog/add', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { product_name, description, price, category, image_url, availability } = req.body;
  try {
    await db.run(
      `INSERT INTO Products (business_id, product_name, description, price, category, image_url, availability) 
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [business_id, product_name, description, parseFloat(price) || 0, category, image_url, availability || 'available']
    );
    req.session.success = "Product item added successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error creating product item.";
  }
  res.redirect('/catalog');
});

// POST /catalog/update
app.post('/catalog/update', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { product_id, product_name, description, price, category, image_url, availability } = req.body;
  try {
    await db.run(
      `UPDATE Products 
       SET product_name = ?, description = ?, price = ?, category = ?, image_url = ?, availability = ?
       WHERE id = ? AND business_id = ?`,
      [product_name, description, parseFloat(price) || 0, category, image_url, availability, product_id, business_id]
    );
    req.session.success = "Product item updated successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating product.";
  }
  res.redirect('/catalog');
});

// POST /catalog/delete
app.post('/catalog/delete', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { product_id } = req.body;
  try {
    await db.run("DELETE FROM Products WHERE id = ? AND business_id = ?", [product_id, business_id]);
    req.session.success = "Product removed from catalog.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error deleting product.";
  }
  res.redirect('/catalog');
});

// GET /leads
app.get('/leads', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const leads = await db.all("SELECT * FROM Leads WHERE business_id = ? ORDER BY created_at DESC", [business_id]);
    res.render('leads', { leads });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading CRM Leads.");
  }
});

// POST /leads/add
app.post('/leads/add', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { name, phone, email, city, budget, requirements, trigger_type, status, notes } = req.body;
  try {
    await db.run(
      `INSERT INTO Leads (business_id, name, phone, email, city, budget, requirements, trigger_type, status, notes) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [business_id, name, phone, email, city, budget, requirements, trigger_type || 'enquiry', status || 'new', notes]
    );

    // Update Analytics counts
    await updateAnalytics(business_id, { leads: 1 });

    req.session.success = "New Lead record created!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error adding new lead.";
  }
  res.redirect('/leads');
});

// POST /leads/update-status
app.post('/leads/update-status', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { lead_id, status } = req.body;
  try {
    await db.run("UPDATE Leads SET status = ? WHERE id = ? AND business_id = ?", [status, lead_id, business_id]);
    
    // Check if status is converted
    if (status === 'converted') {
      await updateAnalytics(business_id, { converted_leads: 1 });
    }
    
    req.session.success = "Lead status updated.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating lead status.";
  }
  res.redirect('/leads');
});

// POST /leads/delete
app.post('/leads/delete', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { lead_id } = req.body;
  try {
    await db.run("DELETE FROM Leads WHERE id = ? AND business_id = ?", [lead_id, business_id]);
    req.session.success = "Lead record deleted.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error deleting lead.";
  }
  res.redirect('/leads');
});

// GET /bookings
app.get('/bookings', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const bookings = await db.all(
      `SELECT b.*, l.name as lead_name 
       FROM Bookings b 
       LEFT JOIN Leads l ON b.lead_id = l.id 
       WHERE b.business_id = ? 
       ORDER BY b.booking_date ASC, b.booking_time ASC`,
      [business_id]
    );
    const leads = await db.all("SELECT id, name FROM Leads WHERE business_id = ?", [business_id]);
    res.render('bookings', { bookings, leads });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading Bookings list.");
  }
});

// POST /bookings/add
app.post('/bookings/add', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { lead_id, customer_name, customer_phone, customer_email, booking_type, booking_date, booking_time, notes } = req.body;
  try {
    await db.run(
      `INSERT INTO Bookings (business_id, lead_id, customer_name, customer_phone, customer_email, booking_type, booking_date, booking_time, status, notes) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [business_id, lead_id || null, customer_name, customer_phone, customer_email, booking_type, booking_date, booking_time, notes]
    );

    // Update Analytics counts
    await updateAnalytics(business_id, { bookings: 1 });

    req.session.success = "Appointment booking registered successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error registering appointment.";
  }
  res.redirect('/bookings');
});

// POST /bookings/update-status
app.post('/bookings/update-status', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { booking_id, status } = req.body;
  try {
    await db.run("UPDATE Bookings SET status = ? WHERE id = ? AND business_id = ?", [status, booking_id, business_id]);
    req.session.success = "Booking status updated.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating booking status.";
  }
  res.redirect('/bookings');
});

// POST /bookings/delete
app.post('/bookings/delete', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { booking_id } = req.body;
  try {
    await db.run("DELETE FROM Bookings WHERE id = ? AND business_id = ?", [booking_id, business_id]);
    req.session.success = "Booking deleted successfully.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error deleting booking.";
  }
  res.redirect('/bookings');
});

// GET /livechat
app.get('/livechat', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    // List distinct customer phones active in recent messages
    const sessions = await db.all(
      `SELECT DISTINCT customer_phone, customer_name FROM Conversations 
       WHERE business_id = ? AND customer_phone != 'SYSTEM'
       ORDER BY created_at DESC`,
      [business_id]
    );

    const selectedPhone = req.query.phone || (sessions.length > 0 ? sessions[0].customer_phone : null);
    let messages = [];
    let chatSession = null;

    if (selectedPhone) {
      messages = await db.all(
        "SELECT * FROM Conversations WHERE business_id = ? AND customer_phone = ? ORDER BY created_at ASC",
        [business_id, selectedPhone]
      );
      
      // Fetch or auto-create active Live Chat session config
      chatSession = await db.get(
        "SELECT * FROM Live_Chat_Sessions WHERE business_id = ? AND customer_phone = ? AND status = 'active'",
        [business_id, selectedPhone]
      );
      if (!chatSession) {
        await db.run(
          "INSERT INTO Live_Chat_Sessions (business_id, customer_phone, customer_name, mode, is_ai_paused) VALUES (?, ?, ?, 'ai_only', 0)",
          [business_id, selectedPhone, sessions.find(s => s.customer_phone === selectedPhone)?.customer_name || 'WhatsApp Contact']
        );
        chatSession = await db.get(
          "SELECT * FROM Live_Chat_Sessions WHERE business_id = ? AND customer_phone = ? AND status = 'active'",
          [business_id, selectedPhone]
        );
      }
    }

    res.render('livechat', { sessions, selectedPhone, messages, chatSession });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading live chat manager.");
  }
});

// POST /livechat/reply
app.post('/livechat/reply', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { customer_phone, customer_name, message_text } = req.body;
  try {
    await db.run(
      `INSERT INTO Conversations (business_id, customer_phone, customer_name, message_from, message_text, message_type, is_ai_response) 
       VALUES (?, ?, ?, 'human', ?, 'text', 0)`,
      [business_id, customer_phone, customer_name, message_text]
    );

    // Update Analytics counts
    await updateAnalytics(business_id, { human_responses: 1, conversations: 1 });

    req.session.success = "Message sent to customer chat stream.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error saving agent reply.";
  }
  res.redirect(`/livechat?phone=${customer_phone}`);
});

// POST /livechat/toggle-ai
app.post('/livechat/toggle-ai', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { customer_phone, is_ai_paused } = req.body;
  try {
    const pause = is_ai_paused === '1' ? 1 : 0;
    await db.run(
      "UPDATE Live_Chat_Sessions SET is_ai_paused = ? WHERE business_id = ? AND customer_phone = ? AND status = 'active'",
      [pause, business_id, customer_phone]
    );
    req.session.success = pause ? "AI Auto-responder paused for this chat." : "AI Auto-responder resumed.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating auto-responder state.";
  }
  res.redirect(`/livechat?phone=${customer_phone}`);
});

// POST /livechat/change-mode
app.post('/livechat/change-mode', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { customer_phone, mode } = req.body;
  try {
    const isPaused = mode === 'human_only' ? 1 : 0;
    await db.run(
      "UPDATE Live_Chat_Sessions SET mode = ?, is_ai_paused = ? WHERE business_id = ? AND customer_phone = ? AND status = 'active'",
      [mode, isPaused, business_id, customer_phone]
    );
    req.session.success = `Chat mode updated to ${mode.replace('_', ' ')}.`;
  } catch (err) {
    console.error(err);
    req.session.error = "Error setting chat takeover mode.";
  }
  res.redirect(`/livechat?phone=${customer_phone}`);
});

// GET /automation
app.get('/automation', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    const rules = await db.all("SELECT * FROM Automation_Rules WHERE business_id = ? ORDER BY created_at DESC", [business_id]);
    res.render('automation', { rules });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading Automation rules list.");
  }
});

// POST /automation/add
app.post('/automation/add', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { rule_name, trigger_type, trigger_delay_hours, trigger_keyword, message_template } = req.body;
  try {
    await db.run(
      `INSERT INTO Automation_Rules (business_id, rule_name, trigger_type, trigger_delay_hours, trigger_keyword, message_template) 
       VALUES (?, ?, ?, ?, ?, ?)`,
      [business_id, rule_name, trigger_type, parseInt(trigger_delay_hours) || null, trigger_keyword || null, message_template]
    );
    req.session.success = "Automation rule created successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error creating automation rule.";
  }
  res.redirect('/automation');
});

// POST /automation/update
app.post('/automation/update', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { rule_id, rule_name, trigger_type, trigger_delay_hours, trigger_keyword, message_template } = req.body;
  try {
    await db.run(
      `UPDATE Automation_Rules 
       SET rule_name = ?, trigger_type = ?, trigger_delay_hours = ?, trigger_keyword = ?, message_template = ? 
       WHERE id = ? AND business_id = ?`,
      [rule_name, trigger_type, parseInt(trigger_delay_hours) || null, trigger_keyword || null, message_template, rule_id, business_id]
    );
    req.session.success = "Automation rule updated successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating rule.";
  }
  res.redirect('/automation');
});

// POST /automation/toggle
app.post('/automation/toggle', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { rule_id, is_active } = req.body;
  try {
    const active = is_active === '1' ? 1 : 0;
    await db.run("UPDATE Automation_Rules SET is_active = ? WHERE id = ? AND business_id = ?", [active, rule_id, business_id]);
    req.session.success = "Rule status updated.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error toggling automation rule status.";
  }
  res.redirect('/automation');
});

// POST /automation/delete
app.post('/automation/delete', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { rule_id } = req.body;
  try {
    await db.run("DELETE FROM Automation_Rules WHERE id = ? AND business_id = ?", [rule_id, business_id]);
    req.session.success = "Automation rule deleted.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error deleting automation rule.";
  }
  res.redirect('/automation');
});

// GET /payments
app.get('/payments', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    let payment = await db.get("SELECT * FROM Payment_Settings WHERE business_id = ?", [business_id]);
    if (!payment) {
      await db.run("INSERT INTO Payment_Settings (business_id) VALUES (?)", [business_id]);
      payment = await db.get("SELECT * FROM Payment_Settings WHERE business_id = ?", [business_id]);
    }
    res.render('payments', { payment });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading payment configuration settings.");
  }
});

// POST /payments/save
app.post('/payments/save', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { upi_id, bank_account_name, bank_account_number, bank_ifsc, payment_link, cod_available, payment_instructions } = req.body;
  const isCod = cod_available === 'on' ? 1 : 0;
  try {
    await db.run(
      `UPDATE Payment_Settings 
       SET upi_id = ?, bank_account_name = ?, bank_account_number = ?, bank_ifsc = ?, payment_link = ?, cod_available = ?, payment_instructions = ?, updated_at = CURRENT_TIMESTAMP
       WHERE business_id = ?`,
      [upi_id, bank_account_name, bank_account_number, bank_ifsc, payment_link, isCod, payment_instructions, business_id]
    );
    req.session.success = "Payment settings saved successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error saving payment credentials.";
  }
  res.redirect('/payments');
});

// GET /analytics
app.get('/analytics', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  
  // Date filters range parsing
  const toDateDefault = new Date().toISOString().split('T')[0];
  const fromDateDefault = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]; // last 30 days
  
  const fromDate = req.query.from_date || fromDateDefault;
  const toDate = req.query.to_date || toDateDefault;

  try {
    // SECTION B - Stats Cards (filtered by date)
    const statsResult = await db.get(
      `SELECT 
        SUM(total_conversations) as conversations, 
        SUM(total_leads) as leads, 
        SUM(total_bookings) as bookings,
        SUM(converted_leads) as converted_leads,
        SUM(ai_responses) as ai_responses,
        SUM(human_responses) as human_responses
       FROM Analytics 
       WHERE business_id = ? AND date BETWEEN ? AND ?`,
      [business_id, fromDate, toDate]
    );

    const totalConversations = statsResult?.conversations || 0;
    const totalLeads = statsResult?.leads || 0;
    const totalBookings = statsResult?.bookings || 0;
    const convertedLeads = statsResult?.converted_leads || 0;
    const aiResponses = statsResult?.ai_responses || 0;
    const humanResponses = statsResult?.human_responses || 0;

    const conversionRate = totalLeads > 0 ? ((convertedLeads / totalLeads) * 100).toFixed(1) : '0.0';

    // SECTION C - Charts data
    const conversationChartData = await db.all(
      `SELECT date, total_conversations as count 
       FROM Analytics 
       WHERE business_id = ? AND date BETWEEN ? AND ? 
       ORDER BY date ASC`,
      [business_id, fromDate, toDate]
    );

    const leadsChartData = await db.all(
      `SELECT status, COUNT(*) as count 
       FROM Leads 
       WHERE business_id = ? AND date(created_at) BETWEEN ? AND ? 
       GROUP BY status`,
      [business_id, fromDate, toDate]
    );

    const bookingsChartData = await db.all(
      `SELECT booking_type, COUNT(*) as count 
       FROM Bookings 
       WHERE business_id = ? AND date(created_at) BETWEEN ? AND ? 
       GROUP BY booking_type`,
      [business_id, fromDate, toDate]
    );

    // SECTION D - Most Asked Topics (Top 10 customer queries)
    const topics = await db.all(
      `SELECT message_text, COUNT(*) as frequency 
       FROM Conversations 
       WHERE business_id = ? AND message_from = 'customer'
       GROUP BY message_text 
       ORDER BY frequency DESC 
       LIMIT 10`,
      [business_id]
    );

    // SECTION E - Plan Usage
    const sub = await db.get("SELECT plan_name, conversation_limit, conversations_used FROM Subscriptions WHERE business_id = ? AND status = 'active'", [business_id]);

    res.render('analytics', {
      filters: { fromDate, toDate },
      stats: { totalConversations, totalLeads, totalBookings, conversionRate, aiResponses, humanResponses },
      chartData: {
        conversations: conversationChartData,
        leads: leadsChartData,
        bookings: bookingsChartData
      },
      topics,
      sub
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error compiling analytics reports.");
  }
});

// GET /settings
app.get('/settings', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const user_id = req.session.user.id;
  try {
    const userProfile = await db.get("SELECT name, email FROM Users WHERE id = ?", [user_id]);
    const bizSettings = await db.get("SELECT * FROM Businesses WHERE id = ?", [business_id]);
    const sub = await db.get("SELECT * FROM Subscriptions WHERE business_id = ? AND status = 'active'", [business_id]);

    res.render('settings', { userProfile, bizSettings, sub });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading settings panels.");
  }
});

// POST /settings/profile
app.post('/settings/profile', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const user_id = req.session.user.id;
  const { name } = req.body;
  try {
    await db.run("UPDATE Users SET name = ? WHERE id = ?", [name, user_id]);
    req.session.user.name = name;
    req.session.success = "User profile updated successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating profile details.";
  }
  res.redirect('/settings');
});

// POST /settings/business
app.post('/settings/business', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { business_name, business_type, phone, working_hours, timezone } = req.body;
  try {
    await db.run(
      `UPDATE Businesses 
       SET business_name = ?, business_type = ?, phone = ?, working_hours = ?, timezone = ?
       WHERE id = ?`,
      [business_name, business_type, phone, working_hours, timezone, business_id]
    );
    req.session.business = await db.get("SELECT * FROM Businesses WHERE id = ?", [business_id]);
    req.session.success = "Business settings saved successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating business profiles.";
  }
  res.redirect('/settings');
});

// POST /settings/upgrade
app.post('/settings/upgrade', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  const { plan } = req.body;
  try {
    // 1. UPDATE Businesses table plan
    await db.run("UPDATE Businesses SET plan = ? WHERE id = ?", [plan, business_id]);

    // 2. UPDATE Subscriptions table
    let limit = 500;
    if (plan === 'professional') limit = 2000;
    if (plan === 'business') limit = 99999;

    await db.run(
      `UPDATE Subscriptions 
       SET plan_name = ?, conversation_limit = ? 
       WHERE business_id = ? AND status = 'active'`,
      [plan, limit, business_id]
    );

    req.session.business.plan = plan;
    req.session.success = "Plan upgraded successfully!";
  } catch (err) {
    console.error(err);
    req.session.error = "Error updating plan limits.";
  }
  res.redirect('/settings');
});

// POST /settings/danger/clear-conversations
app.post('/settings/danger/clear-conversations', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    await db.run("DELETE FROM Conversations WHERE business_id = ?", [business_id]);
    req.session.success = "All conversation history wiped out.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error clearing chats.";
  }
  res.redirect('/settings');
});

// POST /settings/danger/reset-analytics
app.post('/settings/danger/reset-analytics', requireAuth, requireBusinessOwner, requireOnboarded, async (req, res) => {
  const business_id = req.session.user.business_id;
  try {
    await db.run("DELETE FROM Analytics WHERE business_id = ?", [business_id]);
    req.session.success = "Analytics records have been reset.";
  } catch (err) {
    console.error(err);
    req.session.error = "Error clearing analytics logs.";
  }
  res.redirect('/settings');
});


// Start server.js server listener
app.listen(PORT, () => {
  console.log(`===================================================`);
  console.log(`Server is running on http://localhost:${PORT}`);
  console.log(`Universal WhatsApp AI Agent Builder - Online`);
  console.log(`===================================================`);
});
