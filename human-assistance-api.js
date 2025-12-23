/**
 * Real-time Human Assistance API with Transfer Support
 *
 * Features:
 * - Quick transfer to CS button (818-992-5100)
 * - Custom transfer number option
 * - Duplicate response prevention
 * - Real-time card updates
 *
 * Deploy to Railway: railway up
 */

const express = require('express');
const fetch = require('node-fetch');
const path = require('path');
const app = express();

app.use(express.json());
app.use(express.static('public'));

// In-memory store for pending questions (use Redis in production)
const pendingQuestions = new Map();

// Configuration
const GOOGLE_CHAT_WEBHOOK = process.env.GOOGLE_CHAT_WEBHOOK_URL;
const RESPONSE_TIMEOUT_MS = 360000; // 6 minutes max wait
const DEFAULT_CS_NUMBER = "+18189925100"; // Customer Service main line

// Generate unique question ID
function generateQuestionId() {
  return `q_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

// Validate phone number (E.164 format)
function validatePhoneNumber(number) {
  // Remove spaces and dashes
  number = number.replace(/[\s-]/g, '');

  // Must be E.164 format: +1XXXXXXXXXX
  const e164Pattern = /^\+1[2-9][0-9]{9}$/;

  if (!e164Pattern.test(number)) {
    return {
      valid: false,
      error: "Phone number must be in E.164 format: +1XXXXXXXXXX (e.g., +18189925100)"
    };
  }

  return { valid: true };
}

// Create Google Chat card with transfer options
function createQuestionCard(questionData, questionId, responseUrl) {
  const {
    question,
    customer_name,
    customer_phone,
    pkg_code2,
    vac_id,
    context,
    call_id
  } = questionData;

  return {
    cardsV2: [{
      cardId: `question_${questionId}`,
      card: {
        header: {
          title: "🔔 New Customer Question",
          subtitle: `From: ${customer_name || 'Unknown'} (${customer_phone || 'No phone'}) | Call: ${call_id || 'N/A'}`
        },
        sections: [
          {
            header: "Customer Information",
            widgets: [
              {
                decoratedText: {
                  topLabel: "Question",
                  text: question
                }
              },
              {
                decoratedText: {
                  topLabel: "Package Code",
                  text: pkg_code2 || 'N/A'
                }
              },
              {
                decoratedText: {
                  topLabel: "Vacation ID",
                  text: vac_id || 'N/A'
                }
              },
              {
                decoratedText: {
                  topLabel: "Context",
                  text: context || 'No additional context'
                }
              }
            ]
          },
          {
            header: "📞 Quick Transfer",
            widgets: [
              {
                buttonList: {
                  buttons: [{
                    text: `Transfer to Customer Service (${DEFAULT_CS_NUMBER})`,
                    onClick: {
                      action: {
                        function: "transferToCS",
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
          },
          {
            header: "🔢 Or Transfer to Custom Number",
            collapsible: true,
            widgets: [
              {
                textInput: {
                  name: "custom_transfer_number",
                  label: "Enter transfer number",
                  type: "SINGLE_LINE",
                  hintText: "+18189925199"
                }
              },
              {
                textParagraph: {
                  text: "<font color=\"#666666\"><i>Format: +1XXXXXXXXXX (e.g., +18189925100)</i></font>"
                }
              },
              {
                buttonList: {
                  buttons: [{
                    text: "Transfer to This Number",
                    onClick: {
                      action: {
                        function: "transferCustom",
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
          },
          {
            header: "💬 Or Send Text Response",
            collapsible: true,
            widgets: [
              {
                textInput: {
                  label: "Your Response",
                  type: "MULTIPLE_LINE",
                  name: "response_text",
                  hintText: "Type your answer to the customer..."
                }
              },
              {
                textInput: {
                  name: "user_name",
                  label: "Your Name",
                  type: "SINGLE_LINE",
                  hintText: "e.g., Nick"
                }
              },
              {
                buttonList: {
                  buttons: [{
                    text: "Send Response",
                    onClick: {
                      action: {
                        function: "sendResponse",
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
          }
        ]
      }
    }]
  };
}

// Create closed question card
function createClosedCard(questionData, questionId, respondedBy, actionTaken) {
  const {
    question,
    customer_name,
    customer_phone
  } = questionData;

  const now = new Date();
  const timeStr = now.toLocaleTimeString('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: '2-digit',
    minute: '2-digit'
  }) + ' PST';

  return {
    cardsV2: [{
      cardId: `question_${questionId}`,
      card: {
        header: {
          title: "✅ Question Resolved",
          subtitle: `Handled by ${respondedBy}`
        },
        sections: [
          {
            widgets: [
              {
                decoratedText: {
                  topLabel: "Question",
                  text: question
                }
              },
              {
                decoratedText: {
                  topLabel: "Customer",
                  text: `${customer_name || 'Unknown'} (${customer_phone || 'No phone'})`,
                  startIcon: { knownIcon: "PERSON" }
                }
              },
              {
                decoratedText: {
                  topLabel: "Responded By",
                  text: respondedBy,
                  startIcon: { knownIcon: "PERSON" }
                }
              },
              {
                decoratedText: {
                  topLabel: "Action Taken",
                  text: actionTaken,
                  startIcon: { knownIcon: "PHONE" }
                }
              },
              {
                decoratedText: {
                  topLabel: "Time",
                  text: timeStr,
                  startIcon: { knownIcon: "CLOCK" }
                }
              }
            ]
          },
          {
            widgets: [{
              textParagraph: {
                text: "<font color=\"#34A853\">✓ This question has been handled. Card is now closed.</font>"
              }
            }]
          }
        ]
      }
    }]
  };
}

/**
 * Endpoint 1: Agent posts question to Google Chat
 * Called by Retell agent when it needs help
 * WAITS for team response before returning (blocking call)
 */
app.post('/api/human-assistance/ask', async (req, res) => {
  const {
    question,
    customer_name,
    customer_phone,
    call_id,
    context,
    vac_id,
    pkg_code2
  } = req.body;

  // Generate unique ID for this question
  const questionId = generateQuestionId();

  // Store question with pending status
  const questionData = {
    question,
    customer_name,
    customer_phone,
    call_id,
    context,
    vac_id,
    pkg_code2,
    status: 'pending',
    asked_at: new Date(),
    response: null,
    transfer_requested: false,
    transfer_number: null
  };

  pendingQuestions.set(questionId, questionData);

  // Create response URL for fallback web form
  const responseUrl = `https://retell-human-assistance-production.up.railway.app/respond.html?id=${questionId}&q=${encodeURIComponent(question)}`;

  // Create interactive card
  const cardMessage = createQuestionCard(questionData, questionId, responseUrl);

  // Post to Google Chat
  try {
    const chatResponse = await fetch(GOOGLE_CHAT_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cardMessage)
    });

    if (!chatResponse.ok) {
      console.error('Failed to post to Google Chat:', await chatResponse.text());
    } else {
      console.log(`✅ Question ${questionId} posted to Google Chat`);
    }
  } catch (error) {
    console.error('Error posting to Google Chat:', error);
  }

  // WAIT for team response (blocking)
  const startTime = Date.now();
  const checkInterval = 500; // Check every 500ms

  console.log(`⏳ Waiting for team response to ${questionId}...`);

  while (Date.now() - startTime < RESPONSE_TIMEOUT_MS) {
    const currentQuestion = pendingQuestions.get(questionId);

    // Check if response received (either text or transfer)
    if (currentQuestion && currentQuestion.status === 'answered') {
      const responseTime = Date.now() - currentQuestion.asked_at.getTime();
      console.log(`✅ Response received for ${questionId} in ${responseTime}ms`);

      // Clean up after 60 seconds
      setTimeout(() => pendingQuestions.delete(questionId), 60000);

      // Return response to agent
      return res.json({
        success: true,
        question_id: questionId,
        message: currentQuestion.transfer_requested ? "Transfer initiated" : "Team response received",
        response: currentQuestion.response,
        responded_by: currentQuestion.responded_by,
        response_time_ms: responseTime,
        transfer_requested: currentQuestion.transfer_requested || false,
        transfer_number: currentQuestion.transfer_number || null
      });
    }

    // Wait before checking again
    await new Promise(resolve => setTimeout(resolve, checkInterval));
  }

  // Timeout - no response received
  const timeoutQuestion = pendingQuestions.get(questionId);
  if (timeoutQuestion) {
    timeoutQuestion.status = 'timeout';
  }

  console.log(`⏱️ Timeout for question ${questionId} - no response received`);

  return res.json({
    success: false,
    question_id: questionId,
    message: "No response received from team within timeout period",
    timeout: true,
    transfer_requested: false,
    transfer_number: null
  });
});

/**
 * Endpoint: Handle Google Chat card interactions
 * Called when user clicks buttons in the card
 */
app.post('/api/google-chat/interaction', async (req, res) => {
  const event = req.body;

  console.log('📬 Received Google Chat event');

  // Extract function and parameters
  const invokedFunction = event.common?.invokedFunction || event.action?.actionMethodName;
  const parameters = event.common?.parameters || {};
  const formInputs = event.common?.formInputs || event.action?.formInputs || {};
  const userName = event.user?.displayName || 'Team Member';

  console.log('🔍 Invoked function:', invokedFunction);

  // Extract question ID
  let questionId;
  if (event.common?.parameters) {
    questionId = event.common.parameters.question_id;
  } else if (event.action?.parameters) {
    questionId = event.action.parameters.find(p => p.key === 'question_id')?.value;
  }

  if (!questionId) {
    return res.json({
      actionResponse: {
        type: "DIALOG",
        dialogAction: {
          dialog: {
            body: {
              sections: [{
                widgets: [{
                  textParagraph: {
                    text: "❌ Error: Question ID not found"
                  }
                }]
              }]
            }
          }
        }
      }
    });
  }

  // Get question
  const question = pendingQuestions.get(questionId);

  if (!question) {
    return res.json({
      actionResponse: {
        type: "DIALOG",
        dialogAction: {
          dialog: {
            body: {
              header: { title: "⚠️ Not Found" },
              sections: [{
                widgets: [{
                  textParagraph: {
                    text: "Question not found. It may have timed out or been deleted."
                  }
                }]
              }]
            }
          }
        }
      }
    });
  }

  // Check if already answered
  if (question.status === 'answered') {
    return res.json({
      actionResponse: {
        type: "DIALOG",
        dialogAction: {
          dialog: {
            body: {
              header: { title: "⚠️ Already Answered" },
              sections: [{
                widgets: [{
                  textParagraph: {
                    text: `This question has already been answered by ${question.responded_by}.`
                  }
                }]
              }]
            }
          }
        }
      }
    });
  }

  // Handle quick transfer to CS
  if (invokedFunction === 'transferToCS') {
    console.log(`📞 Transferring to CS for question ${questionId}`);

    // Mark as answered
    question.status = 'answered';
    question.response = "I'm going to connect you with our customer service team now.";
    question.transfer_requested = true;
    question.transfer_number = DEFAULT_CS_NUMBER;
    question.responded_by = userName;
    question.responded_at = new Date();

    const responseTime = Math.round((question.responded_at - question.asked_at) / 1000);
    console.log(`✅ Transfer to CS initiated by ${userName} in ${responseTime}s`);

    // Send confirmation
    try {
      const confirmMessage = {
        text: `✅ *Transfer Initiated*\n\n` +
              `Question: "${question.question}"\n` +
              `Customer: ${question.customer_name || 'Unknown'}\n` +
              `Transferred to: Customer Service (${DEFAULT_CS_NUMBER})\n` +
              `By: ${userName}\n` +
              `Response time: ${responseTime} seconds`
      };

      await fetch(GOOGLE_CHAT_WEBHOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(confirmMessage)
      });
    } catch (error) {
      console.error('Error sending confirmation:', error);
    }

    // Return updated card (closed state)
    return res.json({
      renderActions: {
        action: {
          navigations: [{
            updateCard: createClosedCard(
              question,
              questionId,
              userName,
              `Transferred to CS (${DEFAULT_CS_NUMBER})`
            )
          }]
        }
      }
    });
  }

  // Handle custom number transfer
  if (invokedFunction === 'transferCustom') {
    const customNumber = formInputs?.custom_transfer_number?.stringInputs?.value?.[0];

    if (!customNumber) {
      return res.json({
        actionResponse: {
          type: "DIALOG",
          dialogAction: {
            dialog: {
              body: {
                header: { title: "❌ Missing Number" },
                sections: [{
                  widgets: [{
                    textParagraph: {
                      text: "Please enter a transfer number before clicking 'Transfer to This Number'."
                    }
                  }]
                }]
              }
            }
          }
        }
      });
    }

    // Validate number
    const validation = validatePhoneNumber(customNumber);
    if (!validation.valid) {
      return res.json({
        actionResponse: {
          type: "DIALOG",
          dialogAction: {
            dialog: {
              body: {
                header: { title: "❌ Invalid Phone Number" },
                sections: [{
                  widgets: [{
                    textParagraph: {
                      text: validation.error
                    }
                  }]
                }]
              }
            }
          }
        }
      });
    }

    console.log(`📞 Transferring to ${customNumber} for question ${questionId}`);

    // Mark as answered
    question.status = 'answered';
    question.response = "I'm going to connect you with our team now.";
    question.transfer_requested = true;
    question.transfer_number = customNumber;
    question.responded_by = userName;
    question.responded_at = new Date();

    const responseTime = Math.round((question.responded_at - question.asked_at) / 1000);
    console.log(`✅ Custom transfer initiated by ${userName} in ${responseTime}s`);

    // Send confirmation
    try {
      const confirmMessage = {
        text: `✅ *Transfer Initiated*\n\n` +
              `Question: "${question.question}"\n` +
              `Customer: ${question.customer_name || 'Unknown'}\n` +
              `Transferred to: ${customNumber}\n` +
              `By: ${userName}\n` +
              `Response time: ${responseTime} seconds`
      };

      await fetch(GOOGLE_CHAT_WEBHOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(confirmMessage)
      });
    } catch (error) {
      console.error('Error sending confirmation:', error);
    }

    // Return updated card (closed state)
    return res.json({
      renderActions: {
        action: {
          navigations: [{
            updateCard: createClosedCard(
              question,
              questionId,
              userName,
              `Transferred to ${customNumber}`
            )
          }]
        }
      }
    });
  }

  // Handle text response
  if (invokedFunction === 'sendResponse') {
    const responseText = formInputs?.response_text?.stringInputs?.value?.[0];
    const responderName = formInputs?.user_name?.stringInputs?.value?.[0] || userName;

    if (!responseText || responseText.trim().length === 0) {
      return res.json({
        actionResponse: {
          type: "DIALOG",
          dialogAction: {
            dialog: {
              body: {
                header: { title: "❌ Empty Response" },
                sections: [{
                  widgets: [{
                    textParagraph: {
                      text: "Please enter a response before sending."
                    }
                  }]
                }]
              }
            }
          }
        }
      });
    }

    console.log(`📨 Sending text response for question ${questionId}`);

    // Mark as answered
    question.status = 'answered';
    question.response = responseText;
    question.transfer_requested = false;
    question.transfer_number = null;
    question.responded_by = responderName;
    question.responded_at = new Date();

    const responseTime = Math.round((question.responded_at - question.asked_at) / 1000);
    console.log(`✅ Text response sent by ${responderName} in ${responseTime}s`);

    // Send confirmation
    try {
      const confirmMessage = {
        text: `✅ *Response Sent to Customer*\n\n` +
              `Question: "${question.question}"\n` +
              `Your Response: "${responseText}"\n` +
              `Responded by: ${responderName}\n` +
              `Response time: ${responseTime} seconds`
      };

      await fetch(GOOGLE_CHAT_WEBHOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(confirmMessage)
      });
    } catch (error) {
      console.error('Error sending confirmation:', error);
    }

    // Return updated card (closed state)
    return res.json({
      renderActions: {
        action: {
          navigations: [{
            updateCard: createClosedCard(
              question,
              questionId,
              responderName,
              `Response: "${responseText.substring(0, 50)}${responseText.length > 50 ? '...' : ''}"`
            )
          }]
        }
      }
    });
  }

  // Default response for unhandled events
  res.json({});
});

/**
 * Endpoint: Receive response from web form (fallback)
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
  question.transfer_requested = false;
  question.transfer_number = null;

  const responseTime = Math.round((question.responded_at - question.asked_at) / 1000);
  console.log(`✅ Response recorded for ${question_id} by ${user_name} in ${responseTime}s`);

  res.json({
    success: true,
    message: "Response recorded and will be sent to customer"
  });
});

/**
 * Endpoint: List pending questions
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
 * Health check
 */
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    pending_questions: pendingQuestions.size,
    uptime_seconds: Math.round(process.uptime()),
    google_chat_configured: !!GOOGLE_CHAT_WEBHOOK,
    default_cs_number: DEFAULT_CS_NUMBER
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
  console.log(`\n🚀 Human Assistance API with Transfer Support listening on port ${PORT}`);
  console.log(`📱 Google Chat webhook: ${GOOGLE_CHAT_WEBHOOK ? '✅ Configured' : '❌ Not set'}`);
  console.log(`📞 Default CS Number: ${DEFAULT_CS_NUMBER}`);
  console.log(`\nEndpoints:`);
  console.log(`  POST /api/human-assistance/ask - Agent requests help`);
  console.log(`  POST /api/google-chat/interaction - Handle card interactions (transfers & responses)`);
  console.log(`  POST /api/human-assistance/respond - Team sends response (web form fallback)`);
  console.log(`  GET  /api/human-assistance/pending - View pending questions`);
  console.log(`  GET  /health - Health check\n`);
  console.log(`Features:`);
  console.log(`  ✅ Quick transfer to CS (${DEFAULT_CS_NUMBER})`);
  console.log(`  ✅ Custom transfer number input`);
  console.log(`  ✅ Text response option`);
  console.log(`  ✅ Duplicate response prevention`);
  console.log(`  ✅ Real-time card updates\n`);
});

module.exports = app;
