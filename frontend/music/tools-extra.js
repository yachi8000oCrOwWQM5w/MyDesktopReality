/* ---------- NightCord#5 通用撤销/重做/清空（快照式，覆盖所有写入路径） ---------- */
(function(){
  const ta = document.getElementById('score');
  if (!ta) return;
  let hist=[ta.value], idx=0, watch=null;
  const refreshBtns=()=>{
    const u=document.getElementById('undo'), r=document.getElementById('redo');
    if(u) u.disabled = idx<=0;
    if(r) r.disabled = idx>=hist.length-1;
  };
  // 定时快照：value 变化且不是我们自己回退时，截断重做分支并记一步
  watch=setInterval(()=>{
    const v=ta.value;
    if(v!==hist[idx]){ hist=hist.slice(0,idx+1); hist.push(v); if(hist.length>120) hist.shift(); idx=hist.length-1; refreshBtns(); }
  },350);
  const apply=(i)=>{ idx=Math.max(0,Math.min(hist.length-1,i)); ta.value=hist[idx];
    try{ ta.dispatchEvent(new Event('input',{bubbles:true})); }catch(e){}
    if(typeof check==='function') check(); refreshBtns(); };
  const undo=()=>apply(idx-1), redo=()=>apply(idx+1);
  const u=document.getElementById('undo'), r=document.getElementById('redo');
  if(u) u.onclick=undo;
  if(r) r.onclick=redo;
  const clr=document.getElementById('clearScore');
  if(clr) clr.onclick=()=>{
    if(!ta.value.trim()){ if(typeof msg==='function') msg('乐谱本来就是空的','err'); return; }
    if(!window.confirm('确定清空当前乐谱？可点「撤销」找回。')) return;
    hist=hist.slice(0,idx+1); hist.push(''); idx=hist.length-1;
    ta.value=''; const t=document.getElementById('title'); if(t) t.value='';
    if(typeof check==='function') check(); refreshBtns();
    if(typeof msg==='function') msg('乐谱已清空（可撤销）','ok');
  };
  document.addEventListener('keydown',(e)=>{
    if(!(e.ctrlKey||e.metaKey)) return;
    const k=e.key.toLowerCase();
    if(k==='z' && !e.shiftKey){ e.preventDefault(); undo(); }
    else if(k==='y' || (k==='z'&&e.shiftKey)){ e.preventDefault(); redo(); }
  });
  refreshBtns();
})();
