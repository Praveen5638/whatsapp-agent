# Universal WhatsApp AI Agent Builder

A powerful SaaS platform that allows businesses to create, customize, and deploy AI-powered WhatsApp Assistants without writing any code. Businesses can configure their AI agent's personality, load custom knowledge documents, define business guidelines, list their services/products, and integrate WhatsApp to automate leads, bookings, and support.

---

## 🚀 Key Features

### 1. Workspace & Business Management
- **Custom Onboarding:** Quick setup forms for business profiles (Name, Email, Phone, Address, Website).
- **Operations Settings:** Define working hours and select regional timezones (IST, UTC, EST, PST) to guide appointment booking availability.

### 2. Conversational AI Engine (Powered by Gemini)
- **Generative AI Responses:** Leverages Google Gemini 1.5 Flash to understand user intent, context, and follow instructions.
- **Personality Customization:** Adjust agent tone (Professional, Friendly, Formal, Sales Focused, Casual), language preferences, and toggle emoji usage.
- **System Prompt Guidelines:** Write direct natural language instructions (e.g., *"Never offer discounts"* or *"Politely ask for phone number before booking"*).
- **Automatic Fallback:** Gracefully falls back to a rule-based matching system if the API key is not configured or fails.

### 3. Knowledge Base & FAQ Builder
- **Document Indexing:** Upload knowledge files (PDF, DOCX, TXT, CSV, Excel) to train the AI assistant.
- **FAQ Builder:** Add custom Question-Answer pairs with matching keywords for explicit business replies.
- **Catalog Management:** List products and services with descriptions, categories, pricing, and availability. The AI reads this catalog directly to answer price queries.

### 4. Lead Capture & CRM
- **Automation Triggering:** The AI automatically extracts lead fields (Name, Phone, Email, Budget, Requirements) from the chat context.
- **Lead Dashboard:** A structured CRM interface to track lead status (`New`, `Contacted`, `Qualified`, `Converted`, `Lost`).

### 5. Appointment Booking System
- **Booking Types:** Support for phone calls, Google Meet, Zoom, site visits, and in-person sessions.
- **Slot Scheduling:** Form-based slot tracking linked to customer leads.

### 6. Human Takeover & Live Chat
- **AI Pause/Resume:** Instantly pause the AI auto-responder for a particular chat stream.
- **Hybrid Conversation Stream:** Direct chat dashboard for support agents to send replies manually.

### 7. Sandbox Simulator
- **Safe Testing Panel:** Simulated WhatsApp interface to preview and chat with the AI agent to debug rules and prompts before pushing to production.

### 8. Analytics & Super Admin Portal
- **Super Admin Dashboard:** Manage subscription plans (`Starter`, `Professional`, `Business`), suspend/activate accounts, and view platform metrics.
- **Business Analytics:** Track total conversations, conversion rates, leads collected, and average response times.

---

## 🛠️ Technology Stack

- **Backend:** Node.js, Express.js, Express Session
- **Database:** SQLite3 (Serverless database)
- **Templates:** EJS (Embedded JavaScript)
- **Styling:** Vanilla CSS (custom premium dark/light layout framework)
- **AI Integration:** Google Gemini 1.5 Flash (Native `fetch`)

---

## 📂 Project Structure

```text
├── pages/                  # Page schema configuration models
├── public/                 # Static assets
│   ├── css/                # Main stylesheet (style.css)
│   └── js/                 # Client-side scripts (main.js)
├── views/                  # EJS templates
│   ├── partials/           # Layout partials (header, sidebar, footer)
│   └── ...                 # Dashboard page templates
├── workflows/              # Business workflow schemas
├── db.js                   # Database initialization and seeding logic
├── schema.sql              # SQLite database schema structure
├── server.js               # Express application router and server entry point
├── .env                    # Local environment variables (created post-install)
├── package.json            # Node project configuration and scripts
└── README.md               # Project documentation
```

---

## ⚙️ Installation & Setup

### Prerequisites
Make sure you have [Node.js](https://nodejs.org/) installed (v18+ recommended).

### 1. Install Dependencies
Clone the repository and run:
```bash
npm install
```

### 2. Configure Environment Variables
Create a `.env` file in the root directory (or edit the created template):
```env
GEMINI_API_KEY=your_google_gemini_api_key
PORT=3000
```
> **Tip:** You can obtain a free Gemini API Key from [Google AI Studio](https://aistudio.google.com/).

### 3. Run the Application
Start the development server:
```bash
npm start
```
The server will automatically create the database file `database.db` and initialize the schema on its first boot.

### 4. Access the Platform
Open your browser and navigate to:
- **Login URL:** `http://localhost:3000/login`
- **Default Super Admin Credentials:**
  - **Email:** `admin@wa.com`
  - **Password:** `admin123`

---

## 🔒 Security Note
Do **not** commit the `.env` or `database.db` files to public version control. They are automatically ignored in the `.gitignore` setup.
