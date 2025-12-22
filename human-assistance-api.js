/**
 * Real-time Human Assistance API
 *
 * Allows Retell AI agent to request help from humans via Google Chat
 * during a live call and get responses back in real-time.
 *
 * Deploy to Railway: railway up
 */

const express = require('express');
const fetch = require('node-fetch');
const app = express();

app.use(express.json());

// In-memory store for pending questions (use Redis in production)
const pendingQuestions = new Map();

// Configuration
const GOOGLE_CHAT_WEBHOOK = process.env.GOOGLE_CHAT_WEBHOOK_URL;
const RESPONSE_TIMEOUT_MS = 45000; // 45 seconds max wait

// Generate unique question ID
function generateQuestionId() {
  return `q_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Endpoint 1: Agent posts question to Google Chat
 * Called by Retell agent when it needs help
 */
app.post('/api/human-assistance/ask', async (req, res) => {
  const {
    question,
    customer_name,
    customer_phone,
    call_id,
    context
  } = req.body;

  // Generate unique ID for this question
  const questionId = generateQuestionId();

  // Store question with pending status
  pendingQuestions.set(questionId, {
    question,
    customer_name,
    customer_phone,
    call_id,
    context,
    status: 'pending',
    asked_at: new Date(),
    response: null
  });

  // Create Google Chat message with interactive button
  const chatMessage = {
    cardsV2: [{
      cardId: questionId,
      card: {
        header: {
          title: "🆘 Agent Needs Help - LIVE CALL",
          subtitle: `Customer: ${customer_name || 'Unknown'} | ${customer_phone || 'No phone'}`
        },
        sections: [
          {
            header: "❓ Customer Question",
            widgets: [{
              textParagraph: {
                text: `<b>"${question}"</b>`
              }
            }]
          },
          {
            header: "📋 Context",
            widgets: [{
              textParagraph: {
                text: context || "No additional context"
              }
            }]
          },
          {
            widgets: [{
              decoratedText: {
                topLabel: "⚠️ Urgent - Customer Waiting",
                text: "Respond within 45 seconds",
                startIcon: {
                  knownIcon: "CLOCK"
                }
              }
            }]
          },
          {
            widgets: [{
              buttonList: {
                buttons: [{
                  text: "📝 Respond to Customer",
                  onClick: {
                    action: {
                      function: "openResponseDialog",
                      parameters: [{
                        key: "question_id",
                        value: questionId
                      }, {
                        key: "question",
                        value: question
                      }]
                    }
                  }
                }]
              }
            }]
          }
        ]
      }
    }]
  };

  // Post to Google Chat
  try {
    const response = await fetch(GOOGLE_CHAT_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatMessage)
    });

    if (!response.ok) {
      console.error('Failed to post to Google Chat:', await response.text());
    } else {
      console.log(`✅ Question ${questionId} posted to Google Chat`);
    }
  } catch (error) {
    console.error('Error posting to Google Chat:', error);
  }

  // Return immediately to agent with question ID
  res.json({
    success: true,
    question_id: questionId,
    message: "Question posted to team. Checking for response..."
  });
});

/**
 * Endpoint 2: Agent polls for response
 * Called by Retell agent to check if team has responded
 */
app.get('/api/human-assistance/poll/:questionId', async (req, res) => {
  const { questionId } = req.params;
  const startTime = Date.now();

  console.log(`📡 Polling started for question ${questionId}`);

  // Poll for up to 40 seconds (leave buffer before agent timeout)
  const pollInterval = setInterval(async () => {
    const question = pendingQuestions.get(questionId);

    if (!question) {
      clearInterval(pollInterval);
      console.log(`❌ Question ${questionId} not found`);
      return res.json({
        success: false,
        error: "Question not found"
      });
    }

    // Check if response received
    if (question.status === 'answered' && question.response) {
      clearInterval(pollInterval);
      const responseTime = Date.now() - question.asked_at.getTime();
      console.log(`✅ Response received for ${questionId} in ${responseTime}ms`);

      // Clean up after sending response
      setTimeout(() => pendingQuestions.delete(questionId), 60000);

      return res.json({
        success: true,
        has_response: true,
        response: question.response,
        responded_by: question.responded_by,
        response_time_ms: responseTime
      });
    }

    // Check timeout
    if (Date.now() - startTime > RESPONSE_TIMEOUT_MS) {
      clearInterval(pollInterval);
      question.status = 'timeout';
      console.log(`⏱️ Timeout for question ${questionId}`);

      return res.json({
        success: true,
        has_response: false,
        timeout: true,
        message: "No response received within timeout period"
      });
    }
  }, 1000); // Check every second
});

/**
 * Endpoint 3: Receive response from team member
 * Called manually or via automation when team responds
 */
app.post('/api/human-assistance/respond', async (req, res) => {
  const { question_id, response_text, user_name } = req.body;

  const question = pendingQuestions.get(question_id);

  if (!question) {
    return res.json({
      success: false,
      error: "Question not found or already answered"
    });
  }

  if (question.status === 'answered') {
    return res.json({
      success: false,
      error: "Question already answered"
    });
  }

  // Update question with response
  question.status = 'answered';
  question.response = response_text;
  question.responded_by = user_name || 'Team Member';
  question.responded_at = new Date();

  const responseTime = Math.round((question.responded_at - question.asked_at) / 1000);
  console.log(`✅ Response recorded for ${question_id} by ${user_name} in ${responseTime}s`);

  // Send confirmation back to Google Chat
  const confirmMessage = {
    text: `✅ *Response Sent to Customer*\n\n` +
          `Question: "${question.question}"\n` +
          `Your Response: "${response_text}"\n` +
          `Responded by: ${user_name || 'Team Member'}\n` +
          `Response time: ${responseTime} seconds`
  };

  try {
    await fetch(GOOGLE_CHAT_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(confirmMessage)
    });
  } catch (error) {
    console.error('Error sending confirmation:', error);
  }

  res.json({
    success: true,
    message: "Response recorded and will be sent to customer"
  });
});

/**
 * Endpoint 4: List pending questions (for monitoring)
 */
app.get('/api/human-assistance/pending', (req, res) => {
  const pending = Array.from(pendingQuestions.entries())
    .filter(([id, q]) => q.status === 'pending')
    .map(([id, q]) => ({
      question_id: id,
      question: q.question,
      customer: q.customer_name,
      age_seconds: Math.round((Date.now() - q.asked_at) / 1000)
    }));

  res.json({
    count: pending.length,
    questions: pending
  });
});

/**
 * Endpoint 5: Handle Google Chat card interactions
 * Called when user clicks the "Respond to Customer" button
 */
app.post('/api/google-chat/interaction', async (req, res) => {
  const event = req.body;

  console.log('📬 Received Google Chat event:', JSON.stringify(event, null, 2));

  // Send event to webhook for debugging
  try {
    await fetch(GOOGLE_CHAT_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `🔍 DEBUG - Received event:\n\`\`\`\n${JSON.stringify(event, null, 2).substring(0, 1000)}\n\`\`\``
      })
    });
  } catch (err) {
    console.error('Debug post failed:', err);
  }

  // Handle different event types
  // Google Chat sends events with common.invokedFunction for card button clicks
  const invokedFunction = event.common?.invokedFunction || event.action?.actionMethodName;
  const parameters = event.common?.parameters || event.action?.parameters || {};

  console.log('🔍 Invoked function:', invokedFunction);
  console.log('🔍 Parameters:', parameters);

  // Handle opening the response dialog
  if (invokedFunction === 'openResponseDialog') {
    // Extract parameters from either format
    let questionId, question;

    if (event.common?.parameters) {
      // New format: parameters is an object
      questionId = event.common.parameters.question_id;
      question = event.common.parameters.question;
    } else if (event.action?.parameters) {
      // Old format: parameters is an array
      questionId = event.action.parameters.find(p => p.key === 'question_id')?.value;
      question = event.action.parameters.find(p => p.key === 'question')?.value;
    }

    console.log('📝 Opening dialog for question:', questionId);

    // Return dialog card
    return res.json({
        actionResponse: {
          type: 'DIALOG',
          dialogAction: {
            dialog: {
              body: {
                sections: [{
                  header: "Respond to Customer Question",
                  widgets: [
                    {
                      textParagraph: {
                        text: `<b>Question:</b> ${question}`
                      }
                    },
                    {
                      textInput: {
                        name: "response_text",
                        label: "Your Response",
                        type: "MULTIPLE_LINE",
                        hintText: "Type your answer here. The agent will speak this to the customer."
                      }
                    },
                    {
                      textInput: {
                        name: "user_name",
                        label: "Your Name",
                        type: "SINGLE_LINE",
                        hintText: "e.g., Mike (Customer Service)"
                      }
                    },
                    {
                      buttonList: {
                        buttons: [{
                          text: "Send Response",
                          onClick: {
                            action: {
                              function: "submitResponse",
                              parameters: [{
                                key: "question_id",
                                value: questionId
                              }]
                            }
                          }
                        }]
                      }
                    }
                  ]
                }]
              }
            }
          }
        }
      });
  }

  // Handle form submission
  if (invokedFunction === 'submitResponse') {
    // Extract parameters from either format
    let questionId, responseText, userName;

    if (event.common?.parameters) {
      // New format
      questionId = event.common.parameters.question_id;
      responseText = event.common.formInputs?.response_text?.stringInputs?.value?.[0];
      userName = event.common.formInputs?.user_name?.stringInputs?.value?.[0];
    } else if (event.action) {
      // Old format
      questionId = event.action.parameters.find(p => p.key === 'question_id')?.value;
      responseText = event.action.formInputs?.response_text?.stringInputs?.value?.[0];
      userName = event.action.formInputs?.user_name?.stringInputs?.value?.[0];
    }

    console.log('📨 Submitting response for question:', questionId);

    if (!responseText || !userName) {
      return res.json({
        actionResponse: {
          type: 'DIALOG',
          dialogAction: {
            actionStatus: {
              statusCode: 'INVALID_ARGUMENT',
              userFacingMessage: 'Please fill in both your response and your name.'
            }
          }
        }
      });
    }

    // Save the response
    const question = pendingQuestions.get(questionId);

    if (!question) {
      return res.json({
        actionResponse: {
          type: 'DIALOG',
          dialogAction: {
            actionStatus: {
              statusCode: 'NOT_FOUND',
              userFacingMessage: 'Question not found or already answered.'
            }
          }
        }
      });
    }

    if (question.status === 'answered') {
      return res.json({
        actionResponse: {
          type: 'DIALOG',
          dialogAction: {
            actionStatus: {
              statusCode: 'ALREADY_EXISTS',
              userFacingMessage: 'This question has already been answered.'
            }
          }
        }
      });
    }

    // Update question with response
    question.status = 'answered';
    question.response = responseText;
    question.responded_by = userName;
    question.responded_at = new Date();

    const responseTime = Math.round((question.responded_at - question.asked_at) / 1000);
    console.log(`✅ Response recorded for ${questionId} by ${userName} in ${responseTime}s`);

    // Send confirmation back to Google Chat
    const confirmMessage = {
      text: `✅ *Response Sent to Customer*\n\n` +
            `Question: "${question.question}"\n` +
            `Your Response: "${responseText}"\n` +
            `Responded by: ${userName}\n` +
            `Response time: ${responseTime} seconds`
    };

    try {
      await fetch(GOOGLE_CHAT_WEBHOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(confirmMessage)
      });
    } catch (error) {
      console.error('Error sending confirmation:', error);
    }

    // Return success
    return res.json({
      actionResponse: {
        type: 'DIALOG',
        dialogAction: {
          actionStatus: {
            statusCode: 'OK',
            userFacingMessage: `✅ Response sent! The agent will relay your answer to ${question.customer_name || 'the customer'}.`
          }
        }
      }
    });
  }

  // Default response for unhandled events
  res.json({});
});

/**
 * Health check
 */
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    pending_questions: pendingQuestions.size,
    uptime_seconds: Math.round(process.uptime()),
    google_chat_configured: !!GOOGLE_CHAT_WEBHOOK
  });
});

// Cleanup old questions every 5 minutes
setInterval(() => {
  const now = Date.now();
  const maxAge = 10 * 60 * 1000; // 10 minutes

  for (const [id, question] of pendingQuestions.entries()) {
    if (now - question.asked_at.getTime() > maxAge) {
      console.log(`🧹 Cleaning up old question: ${id}`);
      pendingQuestions.delete(id);
    }
  }
}, 5 * 60 * 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 Human Assistance API listening on port ${PORT}`);
  console.log(`📱 Google Chat webhook: ${GOOGLE_CHAT_WEBHOOK ? '✅ Configured' : '❌ Not set'}`);
  console.log(`\nEndpoints:`);
  console.log(`  POST /api/human-assistance/ask - Agent requests help`);
  console.log(`  GET  /api/human-assistance/poll/:id - Agent polls for response`);
  console.log(`  POST /api/human-assistance/respond - Team sends response (API)`);
  console.log(`  POST /api/google-chat/interaction - Google Chat button handler`);
  console.log(`  GET  /api/human-assistance/pending - View pending questions`);
  console.log(`  GET  /health - Health check\n`);
});

module.exports = app;
