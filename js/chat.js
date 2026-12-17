import { read, write, getSession } from "./app.js";

export function getConversations() { return read("skillconnect_conversations"); }
export function openConversation(providerId) {
  const session=getSession();
  const conversations=read("skillconnect_conversations");
  let conversation=conversations.find(c=>c.providerId===providerId&&c.customerId===session?.uid);
  if(!conversation){
    conversation={id:"CV"+Date.now(),providerId,customerId:session?.uid||"guest",messages:[],updatedAt:new Date().toISOString()};
    conversations.push(conversation); write("skillconnect_conversations",conversations);
  }
  return conversation;
}
export function sendMessage(conversationId,text){
  const conversations=read("skillconnect_conversations");
  const conversation=conversations.find(c=>c.id===conversationId);
  if(!conversation) throw new Error("Conversation not found.");
  conversation.messages.push({id:"MSG"+Date.now(),text,sender:getSession()?.uid||"guest",createdAt:new Date().toISOString()});
  conversation.updatedAt=new Date().toISOString();
  write("skillconnect_conversations",conversations);
  return conversation;
}
