import { read, write, toast, statusBadge, money } from "./app.js";

export function table(containerId, headers, rows) {
  const el=document.getElementById(containerId);
  if(!el) return;
  el.innerHTML=`<table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length?rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join("")}</tr>`).join(""):`<tr><td colspan="${headers.length}" class="muted" style="text-align:center;padding:40px">No records found</td></tr>`}</tbody></table>`;
}
export function setCategory(id,patch){
  const cats=read("skillconnect_categories").map(c=>c.id===id?{...c,...patch}:c);
  write("skillconnect_categories",cats);
}
