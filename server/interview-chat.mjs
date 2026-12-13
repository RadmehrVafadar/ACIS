import { fault } from './files.mjs'

const acknowledgment = 'Noted.'
const refusal = 'Let’s keep our focus on the task.'

export function answer(message) {
  if (typeof message !== 'string' || !message.trim() || message.length > 6000)
    throw fault('Enter a message of 1 to 6,000 characters.')
  return /^(?:hi|hello|thanks|thank you|ok|okay|understood)[.!]*$/i.test(message.trim())
    ? acknowledgment
    : refusal
}

// Older attempts may contain free-form hints. Keep the original records private.
export function visibleChats(chats) {
  return chats.map((chat) => ({
    ...chat,
    messages: chat.messages.map((message) =>
      message.role === 'user' || message.content === acknowledgment
        ? message
        : { ...message, content: refusal },
    ),
  }))
}
