export function drawChart(canvasId,labels,data,label="Revenue"){
  if(!window.Chart) return;
  const canvas=document.getElementById(canvasId);
  if(!canvas) return;
  new Chart(canvas,{type:"line",data:{labels,datasets:[{label,data,fill:true,borderColor:"#2563EB",backgroundColor:"rgba(37,99,235,.10)",tension:.35}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{y:{beginAtZero:true,grid:{color:"#EDF2F7"}},x:{grid:{display:false}}}}});
}
