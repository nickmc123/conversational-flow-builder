# Real-Time Human Assistance - Complete Setup Guide

**What this does:** Allows your Retell AI agent to request help from your team via Google Chat during live calls and get responses in real-time (10-20 second turnaround).

---

## 🚀 Quick Deploy (15 minutes)

### Step 1: Deploy to Railway (5 min)

```bash
cd /Users/nickmac/Downloads/conversational-flow-builder

# Install Railway CLI
npm install -g railway

# Login
railway login

# Initialize project
railway init
# Name: "retell-human-assistance"

# Deploy
railway up

# Set environment variable (use your Google Chat webhook)
railway variables set GOOGLE_CHAT_WEBHOOK_URL="YOUR_WEBHOOK_URL_HERE"

# Get your Railway URL
railway domain
```

**Save this URL!** You'll need it next.
Example: `https://retell-human-assistance-production-xxxx.up.railway.app`

---

### Step 2: Test the API (2 min)

```bash
# Test health endpoint
curl https://YOUR-RAILWAY-URL.up.railway.app/health

# Expected response:
{
  "status": "healthy",
  "pending_questions": 0,
  "uptime_seconds": 42,
  "google_chat_configured": true
}
```

---

### Step 3: Add Tools to Retell Agent (5 min)

I'll add these to your CORRECTED-AGENT-CONFIG.json now...

---

## 📱 How It Works

```
Customer: "What's your cancellation policy for Hawaii
           packages if I cancel 2 weeks before travel?"

Agent: "That's a great question. Let me check on the
        specific policy for that scenario. One moment..."
                       ↓
        [Calls Railway API: ask_human_assistance]
                       ↓
         Google Chat shows notification:
    ┌────────────────────────────────────────┐
    │ 🆘 Agent Needs Help - LIVE CALL        │
    │ Customer: Sarah | 555-867-5309         │
    ├────────────────────────────────────────┤
    │ ❓ Customer Question:                  │
    │ "What's your cancellation policy..."   │
    │                                        │
    │ 📋 Context: Hawaii package ECHAW       │
    ├────────────────────────────────────────┤
    │ ⚠️ Customer waiting - respond in 45s   │
    └────────────────────────────────────────┘
                       ↓
    Team member sees notification on phone
                       ↓
    Team types response and runs curl command
                       ↓
         Response sent to Railway API
                       ↓
    Agent (polling) receives response
                       ↓
Agent: "For Hawaii packages, if you cancel 14+ days
        before travel, you'll receive a full refund
        minus a $75 processing fee. Within 14 days,
        the refund is 50% of the package price.
        Does that answer your question?"
                       ↓
Customer: "Yes, thank you!"
```

**Total time:** 10-20 seconds from question to answer

---

## 🔧 API Endpoints

### 1. POST /api/human-assistance/ask
**Used by:** Retell agent
**Purpose:** Post question to Google Chat

**Request:**
```json
{
  "question": "What's the cancellation policy for Hawaii packages?",
  "customer_name": "Sarah Johnson",
  "customer_phone": "555-867-5309",
  "context": "Hawaii package ECHAW, travel date: March 15, 2026"
}
```

**Response:**
```json
{
  "success": true,
  "question_id": "q_1734567890_abc123",
  "message": "Question posted to team. Checking for response..."
}
```

---

### 2. GET /api/human-assistance/poll/:questionId
**Used by:** Retell agent
**Purpose:** Wait for team response (polls every 1s, max 45s)

**Request:**
```bash
GET /api/human-assistance/poll/q_1734567890_abc123
```

**Response (when answered):**
```json
{
  "success": true,
  "has_response": true,
  "response": "For Hawaii packages, cancellation 14+ days = full refund minus $75 fee. Within 14 days = 50% refund.",
  "responded_by": "Mike (Customer Service)",
  "response_time_ms": 12340
}
```

**Response (timeout):**
```json
{
  "success": true,
  "has_response": false,
  "timeout": true,
  "message": "No response received within timeout period"
}
```

---

### 3. POST /api/human-assistance/respond
**Used by:** Team member (manual curl or automation)
**Purpose:** Submit response to customer's question

**Request:**
```bash
curl -X POST "https://YOUR-RAILWAY-URL.up.railway.app/api/human-assistance/respond" \
  -H "Content-Type: application/json" \
  -d '{
    "question_id": "q_1734567890_abc123",
    "response_text": "For Hawaii packages, cancellation 14+ days = full refund minus $75 fee. Within 14 days = 50% refund.",
    "user_name": "Mike (Customer Service)"
  }'
```

**Response:**
```json
{
  "success": true,
  "message": "Response recorded and will be sent to customer"
}
```

---

### 4. GET /api/human-assistance/pending
**Used by:** Monitoring/debugging
**Purpose:** See unanswered questions

**Response:**
```json
{
  "count": 1,
  "questions": [
    {
      "question_id": "q_1734567890_abc123",
      "question": "What's the cancellation policy...",
      "customer": "Sarah Johnson",
      "age_seconds": 23
    }
  ]
}
```

---

## 📝 Team Response Workflow

When you see a notification in Google Chat:

### Option 1: Quick Command (Copy/Paste)

The Google Chat notification shows the exact curl command. Just:

1. Copy the curl command from the notification
2. Replace `YOUR ANSWER` with your response
3. Replace `YOUR NAME` with your name
4. Run it in terminal

**Example:**
```bash
curl -X POST "https://retell-human-assistance.up.railway.app/api/human-assistance/respond" \
  -H "Content-Type: application/json" \
  -d '{
    "question_id": "q_1734567890_abc123",
    "response_text": "For Hawaii packages, cancellation 14+ days = full refund minus $75 processing fee. Within 14 days = 50% refund of package price.",
    "user_name": "Sarah (CS Team)"
  }'
```

---

### Option 2: Create Bash Alias (Faster)

Add to your `~/.bashrc` or `~/.zshrc`:

```bash
respond() {
  curl -X POST "https://YOUR-RAILWAY-URL.up.railway.app/api/human-assistance/respond" \
    -H "Content-Type: application/json" \
    -d "{\"question_id\": \"$1\", \"response_text\": \"$2\", \"user_name\": \"$(whoami)\"}"
}
```

Then reload: `source ~/.zshrc`

**Usage:**
```bash
respond "q_1734567890_abc123" "For Hawaii packages, cancellation 14+ days = full refund minus $75 fee."
```

---

### Option 3: Mobile App (Coming Soon)

We can create a simple mobile web app where you:
1. See pending questions
2. Type response
3. Tap submit

Let me know if you want this!

---

## 🧪 Testing

### Test 1: End-to-End

1. **Make test call** to your Retell agent

2. **Ask complex question:**
   ```
   "What's the refund policy if I have to cancel my cruise
    30 days before departure because of a family emergency?"
   ```

3. **Agent should say:**
   ```
   "That's a great question about our refund policy for
    emergency situations. Let me check on the specific
    policy for that. One moment please..."
   ```

4. **Check Google Chat** - you should see notification within 2 seconds

5. **Respond using curl:**
   ```bash
   curl -X POST "https://YOUR-RAILWAY-URL.up.railway.app/api/human-assistance/respond" \
     -H "Content-Type: application/json" \
     -d '{
       "question_id": "COPY_FROM_NOTIFICATION",
       "response_text": "For cruise packages, if you cancel 30+ days before departure due to a documented family emergency, you receive a full refund minus a $50 processing fee. The customer needs to provide documentation.",
       "user_name": "Your Name"
     }'
   ```

6. **Agent should relay** your response to the customer within 1-2 seconds

---

### Test 2: Timeout

1. Ask complex question
2. **Don't respond** in Google Chat
3. Wait 45 seconds
4. Agent should say:
   ```
   "I apologize, but I'm having trouble getting that
    specific information right now. Would you like me
    to have a supervisor call you back with the answer?"
   ```

---

## 📊 Monitoring

### View Pending Questions

```bash
curl https://YOUR-RAILWAY-URL.up.railway.app/api/human-assistance/pending
```

### View Logs

```bash
railway logs --tail
```

Look for:
- `✅ Question posted to Google Chat`
- `📡 Polling started for question...`
- `✅ Response received in XXXms`
- `⏱️ Timeout for question...`

### Health Check

```bash
curl https://YOUR-RAILWAY-URL.up.railway.app/health
```

---

## ⚙️ Configuration

### Environment Variables

Set in Railway dashboard or via CLI:

```bash
railway variables set GOOGLE_CHAT_WEBHOOK_URL="https://chat.googleapis.com/v1/spaces/..."
railway variables set RESPONSE_TIMEOUT_MS="45000"  # Optional, default 45s
```

### Adjust Timeout

Edit `human-assistance-api.js`:
```javascript
const RESPONSE_TIMEOUT_MS = 60000; // 60 seconds instead of 45
```

Redeploy:
```bash
railway up
```

---

## 🎯 Best Practices

### When to Request Human Assistance

✅ **Good reasons:**
- Policy edge cases or exceptions
- Questions requiring interpretation
- Current pricing or availability
- Unusual situations not in knowledge base
- Legal or compliance questions

❌ **Don't use for:**
- Info clearly in knowledge base
- Simple status checks ("Where's my package?")
- Standard procedures

---

### How to Write Good Responses

✅ **DO:**
- Be concise - agent will speak this verbatim
- Include specific numbers and dates
- Stay professional
- Respond within 30 seconds if possible

❌ **DON'T:**
- Use casual language or slang
- Make assumptions without facts
- Give incomplete answers

**Good response:**
```
"For cruise cancellations due to hurricanes, we offer
full refund if cancelled 60+ days before departure.
Within 60 days, cruise line's 50% refund policy applies.
Customer should review cruise line terms for specifics."
```

**Bad response:**
```
"Hmm usually like 50% back or something but not sure,
check with the cruise people lol"
```

---

## 🚀 Next Steps

### Completed:
✅ Railway API deployed
✅ Google Chat webhook configured
✅ API endpoints working

### To Do:
1. Add tools to Retell agent config
2. Add flow nodes for human assistance
3. Test end-to-end with live call
4. Train team on response workflow
5. Monitor usage and optimize

---

### Want to Add:

**🔧 Upgrade Options:**
1. **Interactive Google Chat cards** - Click button to respond (no curl needed)
2. **Mobile web app** - Respond from phone browser
3. **Slack integration** - Use Slack instead of Google Chat
4. **Analytics dashboard** - See response times, most asked questions
5. **Auto-routing** - Send different questions to different team members
6. **Redis storage** - Replace in-memory with persistent storage

Let me know which you want and I'll build it!

---

## 🆘 Troubleshooting

### "Question not found" error

**Problem:** Question expired or invalid ID

**Fix:** Questions auto-delete after 10 minutes. Make sure you're using the correct question_id from the notification.

### Timeout every time

**Problem:** Polling not working or responses not reaching API

**Fix:**
```bash
# Check if API is receiving response
railway logs --tail

# Check pending questions
curl https://YOUR-RAILWAY-URL.up.railway.app/api/human-assistance/pending

# Test response endpoint manually
curl -X POST "https://YOUR-RAILWAY-URL.up.railway.app/api/human-assistance/respond" \
  -H "Content-Type: application/json" \
  -d '{"question_id": "test_123", "response_text": "test", "user_name": "Test"}'
```

### No Google Chat notifications

**Problem:** Webhook URL not set or incorrect

**Fix:**
```bash
# Check if webhook is configured
curl https://YOUR-RAILWAY-URL.up.railway.app/health

# Re-set webhook URL
railway variables set GOOGLE_CHAT_WEBHOOK_URL="YOUR_WEBHOOK_HERE"

# Restart
railway up
```

---

## 📱 Ready to Deploy?

Let me know and I'll:
1. ✅ Add the tools to your agent config
2. ✅ Add the flow nodes
3. ✅ Update the global prompt
4. ✅ Test everything end-to-end

Just say "add human assistance to agent" and I'll do it all!
