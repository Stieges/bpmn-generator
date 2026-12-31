/**
 * Chat Agent — discovery conversation with the user before Logic-Core
 * extraction. Multi-turn; decides when enough context has been gathered
 * and produces a suggestedSummary to feed into the modeler agent.
 */

import { extractPromptSection } from './prompt-sections.js';

// Bounds on the conversation a client sends. A discovery chat is a few dozen short turns; a
// pasted process description can be long, so one message may hold 20 000 characters. Together
// that is at most 1 000 000 characters, well inside the HTTP body cap (10 MB).
export const CHAT_MESSAGES_MAX = 50;
export const CHAT_CONTENT_MAX = 20_000;
const CHAT_ROLES = new Set(['user', 'assistant']);

/**
 * Why `messages` is not a conversation the chat agent accepts, or null. Only `user` and
 * `assistant` turns with string `content` pass: the agent puts its own system prompt first, and a
 * client `system` (or `tool`, `developer`, …) message would follow it with the same authority
 * (#117). The text names an index and a limit, never client content.
 */
export function chatMessagesError(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return 'messages must be a non-empty array';
  if (messages.length > CHAT_MESSAGES_MAX) return `messages must hold at most ${CHAT_MESSAGES_MAX} entries`;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m === null || typeof m !== 'object' || Array.isArray(m)) return `messages[${i}] must be an object { role, content }`;
    if (!CHAT_ROLES.has(m.role)) return `messages[${i}].role must be "user" or "assistant"`;
    if (typeof m.content !== 'string') return `messages[${i}].content must be a string`;
    if (m.content.length > CHAT_CONTENT_MAX) {
      return `messages[${i}].content must be at most ${CHAT_CONTENT_MAX} characters`;
    }
  }
  return null;
}

function extractJsonReply(text) {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/);
  const jsonText = fenced ? fenced[1] : text.trim();

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Chat agent: could not parse LLM response as JSON');
  }
  if (!parsed || typeof parsed.reply !== 'string') {
    throw new Error('Chat agent: LLM response is missing a "reply" string');
  }

  // Strict: the string "false" is not true, and a summary that is not a string (an object, say)
  // must not travel on as `userText`, where orchestrate would take an object for a Logic-Core.
  return {
    reply: parsed.reply,
    readyToGenerate: parsed.readyToGenerate === true,
    suggestedSummary: typeof parsed.suggestedSummary === 'string' ? parsed.suggestedSummary : null,
  };
}

export async function chatAgent({ messages, llmProvider }) {
  if (!llmProvider) {
    throw new Error('Chat agent requires an llmProvider');
  }
  const messagesError = chatMessagesError(messages);
  if (messagesError) throw new Error(`Chat agent: ${messagesError}`);

  // Role and content only: any other field a client set (`name`, `tool_calls`, …) stays behind.
  const systemPrompt = extractPromptSection('Chat Discovery Prompt');
  const fullMessages = [{ role: 'system', content: systemPrompt },
    ...messages.map(({ role, content }) => ({ role, content }))];

  const raw = await llmProvider(fullMessages, {
    responseFormat: { type: 'json_object' },
  });

  return extractJsonReply(raw);
}
