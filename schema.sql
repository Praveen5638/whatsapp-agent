-- ====================================================================
-- Universal WhatsApp AI Agent Builder - Database Schema Definition
-- ====================================================================

-- 1. Table: Businesses
CREATE TABLE Businesses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_name TEXT NOT NULL,
    business_type TEXT CHECK(business_type IN ('coaching', 'hotel', 'restaurant', 'gym', 'clinic', 'salon', 'real_estate', 'ecommerce', 'other')) NOT NULL,
    owner_id INTEGER, -- Foreign key linking to Users(id)
    logo TEXT, -- Stores image reference
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    address TEXT,
    website TEXT,
    working_hours TEXT,
    timezone TEXT CHECK(timezone IN ('IST', 'UTC', 'EST', 'PST')) NOT NULL,
    plan TEXT CHECK(plan IN ('starter', 'professional', 'business')) NOT NULL,
    is_active BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES Users(id) ON DELETE SET NULL
);

-- 2. Table: Users
CREATE TABLE Users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL, -- Password field
    role TEXT CHECK(role IN ('super_admin', 'business_owner')) NOT NULL,
    business_id INTEGER, -- Foreign key linking to Businesses(id)
    is_active BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE SET NULL
);

-- 3. Table: Subscriptions
CREATE TABLE Subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL, -- Foreign key linking to Businesses(id)
    plan_name TEXT CHECK(plan_name IN ('starter', 'professional', 'business')) NOT NULL,
    status TEXT CHECK(status IN ('active', 'expired', 'cancelled')) NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    conversation_limit INTEGER NOT NULL,
    conversations_used INTEGER DEFAULT 0,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 4. Table: AI_Agents
CREATE TABLE AI_Agents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    agent_name TEXT NOT NULL,
    agent_goal TEXT CHECK(agent_goal IN ('generate_leads', 'close_sales', 'support_customers', 'book_meetings')) NOT NULL,
    response_style TEXT CHECK(response_style IN ('professional', 'friendly', 'formal', 'sales_focused', 'casual')) NOT NULL,
    language TEXT CHECK(language IN ('english', 'hindi', 'hinglish', 'multilingual')) NOT NULL,
    emoji_enabled BOOLEAN DEFAULT 1,
    reply_length TEXT CHECK(reply_length IN ('short', 'medium', 'long')) NOT NULL,
    system_prompt TEXT,
    is_active BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 5. Table: Conversations
CREATE TABLE Conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_name TEXT,
    message_from TEXT CHECK(message_from IN ('customer', 'agent', 'human')) NOT NULL,
    message_text TEXT NOT NULL,
    message_type TEXT CHECK(message_type IN ('text', 'image', 'document')) NOT NULL,
    is_ai_response BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 6. Table: WhatsApp_Config
CREATE TABLE WhatsApp_Config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER UNIQUE NOT NULL,
    phone_number TEXT,
    is_verified BOOLEAN DEFAULT 0,
    webhook_url TEXT,
    whatsapp_api_token TEXT,
    is_connected BOOLEAN DEFAULT 0,
    connected_at DATETIME,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 7. Table: Knowledge_Files
CREATE TABLE Knowledge_Files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    file_type TEXT CHECK(file_type IN ('pdf', 'docx', 'txt', 'csv', 'excel')) NOT NULL,
    file_content TEXT,
    status TEXT CHECK(status IN ('uploading', 'indexing', 'indexed', 'failed')) DEFAULT 'uploading',
    uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 8. Table: FAQs
CREATE TABLE FAQs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    keywords TEXT, -- Comma-separated list
    is_active BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 9. Table: Products
CREATE TABLE Products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    description TEXT,
    price DECIMAL(10, 2) NOT NULL,
    category TEXT,
    image_url TEXT,
    availability TEXT CHECK(availability IN ('available', 'out_of_stock', 'coming_soon')) DEFAULT 'available',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 10. Table: Leads
CREATE TABLE Leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    name TEXT,
    phone TEXT,
    email TEXT,
    city TEXT,
    budget TEXT,
    requirements TEXT,
    trigger_type TEXT CHECK(trigger_type IN ('keyword', 'booking', 'order', 'enquiry', 'demo')) NOT NULL,
    status TEXT CHECK(status IN ('new', 'contacted', 'qualified', 'converted', 'lost')) DEFAULT 'new',
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 11. Table: Bookings
CREATE TABLE Bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    lead_id INTEGER,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT,
    booking_type TEXT CHECK(booking_type IN ('phone_call', 'google_meet', 'zoom', 'in_person', 'demo', 'site_visit')) NOT NULL,
    booking_date DATE NOT NULL,
    booking_time TEXT NOT NULL,
    status TEXT CHECK(status IN ('pending', 'confirmed', 'cancelled', 'completed')) DEFAULT 'pending',
    notes TEXT,
    reminder_sent BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE,
    FOREIGN KEY (lead_id) REFERENCES Leads(id) ON DELETE SET NULL
);

-- 12. Table: Live_Chat_Sessions
CREATE TABLE Live_Chat_Sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_name TEXT,
    mode TEXT CHECK(mode IN ('ai_only', 'human_only', 'hybrid')) DEFAULT 'ai_only',
    is_ai_paused BOOLEAN DEFAULT 0,
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    ended_at DATETIME,
    status TEXT CHECK(status IN ('active', 'closed')) DEFAULT 'active',
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 13. Table: Automation_Rules
CREATE TABLE Automation_Rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    rule_name TEXT NOT NULL,
    trigger_type TEXT CHECK(trigger_type IN ('after_conversation', 'after_lead', 'after_booking', 'keyword')) NOT NULL,
    trigger_delay_hours INTEGER,
    trigger_keyword TEXT,
    message_template TEXT NOT NULL,
    is_active BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 14. Table: Payment_Settings
CREATE TABLE Payment_Settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER UNIQUE NOT NULL,
    upi_id TEXT,
    bank_account_name TEXT,
    bank_account_number TEXT,
    bank_ifsc TEXT,
    payment_link TEXT,
    cod_available BOOLEAN DEFAULT 0,
    payment_instructions TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);

-- 15. Table: Analytics
CREATE TABLE Analytics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    date DATE NOT NULL,
    total_conversations INTEGER DEFAULT 0,
    total_leads INTEGER DEFAULT 0,
    total_bookings INTEGER DEFAULT 0,
    converted_leads INTEGER DEFAULT 0,
    ai_responses INTEGER DEFAULT 0,
    human_responses INTEGER DEFAULT 0,
    avg_response_time_seconds INTEGER DEFAULT 0,
    most_asked_topic TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_id) REFERENCES Businesses(id) ON DELETE CASCADE
);
