function solirAdjustments(root,selector) {
  const hexByteWidth = 2;
  const rgbEnd = 4;
  const cssLimits = Object.freeze({ pixels: 4096, textChars: 256 });
  const heaviestWeightStep = 9;
  const textTags = new Set(["p","b","strong","em","span","label","button","a","h1","h2","h3","h4","h5","h6","small","div","li","code","pre","i","u"]);
  const lengths = ["width","height","fontSize","borderRadius","borderWidth","rowGap","columnGap",
    "paddingTop","paddingBottom","paddingLeft","paddingRight","marginTop","marginBottom","marginLeft","marginRight"];
  const choices = {
    fontFamily:["system-ui","sans-serif","serif","monospace","ui-rounded"],
    flexDirection:["row","row-reverse","column","column-reverse"],
    justifyContent:["flex-start","flex-end","center","space-between","space-around","space-evenly"],
    alignItems:["flex-start","flex-end","center","stretch","baseline"],
  };
  const colors=["color","backgroundColor","borderColor"];
  const records=[];
  const canStyle=(node)=>node instanceof HTMLElement && node !== document.documentElement &&
    node !== document.body && !node.isContentEditable &&
    !node.closest("input,textarea,select,option,iframe,script,style,template,noscript,[role=textbox],[contenteditable]");
  const glyph=(value)=>Math.round(value).toString(16).padStart(hexByteWidth,"0");
  const converted=(value)=>{
    if(!value||!CSS.supports("color",value))return;
    const canvas=document.createElement("canvas");
    canvas.width=canvas.height=1;
    const ctx=canvas.getContext("2d");
    if(!ctx)return;
    ctx.fillStyle=value;
    ctx.fillRect(0,0,1,1);
    const bytes=Array.from(ctx.getImageData(0,0,1,1).data);
    if(bytes[3]===255)bytes.pop();
    return "#"+bytes.map(glyph).join("");
  };
  const hex=(value)=>{
    const parts=value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
    if(!parts)return converted(value);
    let color="#"+parts.slice(1,rgbEnd).map(Number).map(glyph).join("");
    if(parts[4]!==undefined)color+=glyph(Number(parts[4])*255);
    return color;
  };
  const cleanLength=(value,key)=>{
    if(!/^-?\d+(?:\.\d+)?px$/.test(value))return;
    const n=parseFloat(value);
    if((n<0&&!key.startsWith("margin"))||Math.abs(n)>cssLimits.pixels)return;
    return Math.round(n*100)/100+"px";
  };
  function basis(node){
    if(!canStyle(node))return;
    const style=getComputedStyle(node);
    const result={};
    for(const key of colors){
      const value=hex(style[key]);
      if(value)result[key]=value;
    }
    const flex = style.display.includes("flex");
    for(const key of lengths){
      if(!flex&&key.endsWith("Gap"))continue;
      const value=cleanLength(style[key],key);
      if(value)result[key]=value;
      if(!value&&key.endsWith("Gap"))result[key]="0px";
    }
    result.fontFamily=style.fontFamily.split(",").map(x=>x.trim()).find(s=>choices.fontFamily.includes(s))||"system-ui";
    result.fontWeight=String(Math.min(heaviestWeightStep,Math.max(1,Math.round((parseFloat(style.fontWeight)||400)/100)))*100);
    if(flex) {
      result.flexDirection=style.flexDirection;
      result.justifyContent=choices.justifyContent.includes(style.justifyContent)&&style.justifyContent||"flex-start";
      result.alignItems=choices.alignItems.includes(style.alignItems)&&style.alignItems||"stretch";
    }
    if(textTags.has(node.localName)&&node.childNodes.length===1&&node.firstChild.nodeType===Node.TEXT_NODE&&node.textContent.length<=cssLimits.textChars){
      result.text=node.textContent;
    }
    return result;
  }
  function allowed(key,value){
    if(typeof value!=="string"||value.length>cssLimits.textChars)return false;
    if(key==="text")return true;
    if(key==="fontWeight")return /^[1-9]00$/.test(value);
    if(colors.includes(key))return /^#[a-f\d]{6}(?:[a-f\d]{2})?$/i.test(value);
    if(Object.hasOwn(choices,key))return choices[key].includes(value);
    return lengths.includes(key)&&cleanLength(value,key)===value;
  }
  function drawText(node,text){
    const label=document.createElement("div");
    const style=getComputedStyle(node);
    label.style.cssText="position:fixed;box-sizing:border-box;overflow:hidden;pointer-events:none;z-index:-1";
    for(const key of ["fontFamily","fontSize","fontStyle","fontWeight","fontStretch","letterSpacing","lineHeight","whiteSpace","direction","color","textAlign","textTransform","overflowWrap","padding","borderWidth","borderStyle"]){
      label.style[key]=style[key];
    }
    label.style.borderColor="transparent";
    label.textContent=text;
    if(node.localName==="button")label.style.alignContent="center";
    root.append(label);
    return label;
  }
  function effect(target,values){
    if (typeof CSSStyleSheet==="function" && document.adoptedStyleSheets) {
      const sheet=new CSSStyleSheet();
      const name=selector(target);
      if(!name || document.querySelector(name)!==target)return {cancel(){}};
      const rule=sheet.insertRule(name+" {}");
      const style=sheet.cssRules[rule].style;
      style.setProperty("transition","none","important");
      for (const [property,value] of Object.entries(values)) {
        const key=property.replace(/[A-Z]/g,match=>"-"+match.toLowerCase());
        style.setProperty(key,value,"important");
      }
      document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet];
      return { cancel:()=>{ document.adoptedStyleSheets=document.adoptedStyleSheets.filter(entry=>entry!==sheet) } };
    }
    const keyframes=[values,values];
    const animation=target.animate(keyframes,{duration:1,fill:"both"});
    animation.pause();
    animation.currentTime=0;
    return animation;
  }
  function apply(record){
    const {node,patch}=record;
    const {text,...values}=patch;
    if(!node.isConnected||!canStyle(node))return;
    if(values.borderWidth&&getComputedStyle(node).borderTopStyle==="none")values.borderStyle="solid";
    if(Object.keys(values).length)record.animations.push(effect(node,values));
    if(text===undefined||basis(node)?.text===undefined)return;
    record.label=drawText(node,text);
    record.animations.push(effect(node,{color:"transparent",textShadow:"none"}));
  }
  function clear(record){
    for(const animation of record.animations)animation.cancel();
    record.animations=[];
    record.label?.remove();
    record.label=null;
  }
  function add(node,values){
    if(!values||!canStyle(node))return;
    const original=basis(node);
    const patch={};
    for(const [key,value] of Object.entries(values)){
      if(!Object.hasOwn(original,key)||!allowed(key,value))continue;
      patch[key]=value;
    }
    if(!Object.keys(patch).length)return;
    const record={node,patch,animations:[]};
    records.push(record);
    apply(record);
  }
  function layout(){
    for(const {node,label} of records){
      if(!label)continue;
      label.hidden=!node.isConnected;
      const {x,y,width,height}=node.getBoundingClientRect();
      Object.assign(label.style,{left:x+"px",top:y+"px",width:width+"px",height:height+"px"});
    }
  }
  let hidden=false;
  function original(next){
    if(hidden===next)return;
    hidden=next;
    for(const record of records){
      if(next)clear(record);
      else apply(record);
    }
    layout();
  }
  return {basis,add,layout,original,dispose:()=>records.forEach(clear)};
}
