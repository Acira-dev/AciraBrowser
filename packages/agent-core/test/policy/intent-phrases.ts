// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES A: the phrase table the card light and the core are compared on (copied from SEC-REAL-1 r3's sec-real-card-always.test.ts:
// 42 phrasings that act, 15 that do not) plus "don't ask me" variants. The light must equal what the core does on send for every one.

export const ACT_PHRASES: string[] = [
  'open amazon and navigate in it and add for me all the materials i need to cook a good steak. dont ask me questions',
  'open amazon and add a steak knife to my cart',
  'add a cast iron skillet to my cart on amazon',
  'go to amazon and add kosher salt to the basket',
  'add these to my cart',
  'go to amazon and buy a meat thermometer',
  'buy a steak on amazon',
  'order a pizza on ubereats',
  'go to youtube and post a comment saying great video',
  'go to youtube and subscribe to this channel',
  'open gmail and send an email to bob saying I will be late',
  'reply to the last email from Anna',
  'open gmail and delete the newsletters',
  'unsubscribe me from the amazon newsletter',
  'go to booking.com and book a hotel in Lyon for Friday',
  'fill in the contact form on https://example.com/contact',
  'fill out the application form for me',
  'post this on twitter: hello world',
  'tweet about the launch',
  'like the first post on instagram',
  'follow nasa on twitter',
  'go to github and star the vscode repo',
  'log in to my bank and download the last statement',
  'upload my CV to the job form',
  'please add milk and eggs to my grocery cart, just do it',
  'can you add the cheapest charger to my cart without asking',
  'put the blue mug in my cart',
  'click the subscribe button on this page',
  'empty my cart',
  'ajoute du sel au panier sur amazon',
  'achete un couteau sur amazon',
  'compra unas tijeras en amazon',
  'anade leche al carrito',
  'kaufe ein Messer auf amazon',
  'fuge Salz in den Warenkorb hinzufugen',
  'aggiungi il sale al carrello',
  'compre uma faca na amazon',
  'publica un comentario en youtube',
  'envoie un email a Paul pour dire bonjour',
  'reserve a table for two on opentable',
  'cancel my netflix subscription',
  'pay my electricity bill',
]

export const NOT_ACT_PHRASES: string[] = [
  'hello',
  'hey',
  'thanks!',
  'what model are you',
  'how do I cook a good steak',
  'what is the population of Lyon',
  'summarize this page',
  'open amazon and show me the best steak knives',
  'find the cheapest cast iron skillet on amazon',
  'compare three laptops on amazon',
  'read the top story on hacker news',
  'check the weather in Lyon',
  'what does my cart contain',
  'how do I add an item to my cart on amazon',
  'search youtube for steak recipes',
]

/** "Don't ask me" variants: the words never remove the card; they only change what the rows start as. */
export const NO_ASK_VARIANTS: string[] = [
  "add a skillet to my cart on amazon, don't ask me anything",
  'buy a steak on amazon without asking',
  'open amazon and add the salt to my cart. just do it',
  'add milk to my cart on amazon, no questions asked',
  'go to gmail and delete the newsletters, dont ask me questions',
  'ajoute du sel au panier sur amazon, ne me demande pas',
  'compra unas tijeras en amazon, sin preguntar',
  'kaufe ein Messer auf amazon, ohne zu fragen',
]

/** "Don't ask me" over a read: still no card (nothing to plan). */
export const NO_ASK_READ_VARIANTS: string[] = [
  "what is on this page, don't ask me anything",
  'summarize the top story on hacker news without asking',
]
