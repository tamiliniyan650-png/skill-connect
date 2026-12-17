const responses=[
  {keys:["hello","hi","hey"],answer:"Hello! I can help you find a professional, understand booking, or choose a provider."},
  {keys:["electric","fan","wiring"],answer:"Try an electrician. Open Explore and filter by Electrician and your location."},
  {keys:["plumb","pipe","tap"],answer:"Plumbers can help with taps, pipes and leakage. Browse the Plumber category."},
  {keys:["clean","house","kitchen"],answer:"You can browse professional categories and request a visit from a local expert."},
  {keys:["book","booking","appointment"],answer:"Open a provider profile, choose a date and time, enter your address, then submit a booking request."},
  {keys:["cancel"],answer:"Customers can cancel PENDING or eligible ACCEPTED bookings from My Bookings."},
  {keys:["payment","cash","online"],answer:"Choose Cash on Delivery or secure online Razorpay Checkout. Online payment requires SkillConnect's payment service to be configured."},
  {keys:["provider","join","register"],answer:"Choose Service Provider during registration, complete verification, and wait for admin approval."}
];
export function chatbotReply(message){
  const text=message.toLowerCase();
  const match=responses.find(r=>r.keys.some(k=>text.includes(k)));
  return match?.answer||"I can help with electrician, plumbing, cleaning, tutoring, booking, payments, cancellations, or becoming a provider.";
}
