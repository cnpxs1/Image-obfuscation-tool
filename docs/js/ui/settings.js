function blobMayHaveTransparency(n){return n==="image/png"||n==="image/webp"||n==="image/gif"}let opaqueBackgroundColor="#ffffff",imageQuality=1,colorPickerInstance=null,colorPickerSyncing=!1,colorPickerWaiting=!1;function getColorInfo(n){const e=n.toRGBA();return{hexString:"#"+n.toHEXA().toString().slice(1,7).toUpperCase(),rgb:{r:Math.round(e.r!==void 0?e.r:e[0]),g:Math.round(e.g!==void 0?e.g:e[1]),b:Math.round(e.b!==void 0?e.b:e[2])}}}function getCurrentColorInfo(){if(colorPickerInstance)return getColorInfo(colorPickerInstance.getColor());let n=opaqueBackgroundColor||"#FFFFFF";const e=/^#?([a-f\d])([a-f\d])([a-f\d])$/i.exec(n);e&&(n="#"+e[1]+e[1]+e[2]+e[2]+e[3]+e[3]);const i=/^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(n);return i?{hexString:"#"+i.slice(1,4).join("").toUpperCase(),rgb:{r:parseInt(i[1],16),g:parseInt(i[2],16),b:parseInt(i[3],16)}}:{hexString:"#FFFFFF",rgb:{r:255,g:255,b:255}}}function handleColorChange(n){if(colorPickerSyncing)return;const e=getColorInfo(n);updateColorInputs(e,!0),updateColorPreview(e.hexString),opaqueBackgroundColor=e.hexString}function createColorPicker(n){const e=Pickr.create(n);return e.on("change",handleColorChange),e.on("init",function(){if(colorPickerSyncing)return;colorPickerSyncing=!0;try{e.setColor(opaqueBackgroundColor,!0)}finally{colorPickerSyncing=!1}const i=getColorInfo(e.getColor());updateColorInputs(i,!0),updateColorPreview(i.hexString),opaqueBackgroundColor=i.hexString}),colorPickerInstance=e,e}function disposeColorPicker(){if(colorPickerInstance){colorPickerInstance.off("change",handleColorChange);try{colorPickerInstance.destroyAndRemove()}catch{}colorPickerInstance=null}const n=document.getElementById("color-picker-mount");n&&(n.innerHTML='<div id="color-picker-box"></div>')}function disconnectColorPicker(){}function initColorPicker(){if(usePickr){if(typeof window.Pickr>"u"){!colorPickerWaiting&&window.pickrResources&&window.pickrResources.promise?(colorPickerWaiting=!0,window.pickrResources.promise.then(function(){colorPickerWaiting=!1,initColorPicker()},function(){colorPickerWaiting=!1,logWarn(t("log.category.color"),t("log.msg.pickrNotLoaded"))})):logWarn(t("log.category.color"),t("log.msg.pickrNotLoaded"));return}if(typeof Pickr.create!="function"){logWarn(t("log.category.color"),t("log.msg.pickrNotLoaded"));return}if(!colorPickerInstance)try{const n=document.getElementById("color-picker-mount");!document.getElementById("color-picker-box")&&n&&(n.innerHTML='<div id="color-picker-box"></div>'),createColorPicker({el:"#color-picker-box",theme:"classic",inline:!0,showAlways:!0,comparison:!1,lockOpacity:!0,defaultRepresentation:"HEX",default:opaqueBackgroundColor,components:{preview:!1,opacity:!1,hue:!0,interaction:{hex:!1,rgba:!1,hsla:!1,input:!1,save:!1}}}),logLog(t("log.msg.colorPickerInitSuccess"))}catch(n){logError(t("log.category.color"),t("log.msg.colorPickerInitFailed",{msg:n.message||n}))}}}function updateColorInputs(n,e){const i=document.getElementById("hex-input"),c=document.getElementById("rgb-r-input"),r=document.getElementById("rgb-g-input"),l=document.getElementById("rgb-b-input"),s=document.activeElement,E=n||getCurrentColorInfo(),{hexString:o,rgb:u}=E,{r:I,g,b}=u;o!==void 0&&i&&(e||s!==i)&&(i.value=o),I!==void 0&&c&&(e||s!==c)&&(c.value=I),g!==void 0&&r&&(e||s!==r)&&(r.value=g),b!==void 0&&l&&(e||s!==l)&&(l.value=b)}function updateColorPreview(n){const e=document.getElementById("color-preview");e&&(e.style.backgroundColor=n)}function updateColorFromHex(n){if(/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/.test(n)){if(colorPickerInstance){colorPickerSyncing=!0;try{colorPickerInstance.setColor(n,!0)}finally{colorPickerSyncing=!1}updateColorInputs(null)}opaqueBackgroundColor=n,updateColorPreview(n)}}function updateColorFromRgb(){const n=document.getElementById("rgb-r-input"),e=document.getElementById("rgb-g-input"),i=document.getElementById("rgb-b-input");if(!n||!e||!i)return;const c=parseInt(n.value)||0,r=parseInt(e.value)||0,l=parseInt(i.value)||0;if(c>=0&&c<=255&&r>=0&&r<=255&&l>=0&&l<=255){const s="#"+[c,r,l].map(E=>E.toString(16).padStart(2,"0")).join("");if(colorPickerInstance){colorPickerSyncing=!0;try{colorPickerInstance.setColor(s,!0)}finally{colorPickerSyncing=!1}updateColorInputs(null)}opaqueBackgroundColor=s,updateColorPreview(s)}}function showLicenseInfo(){const n=document.querySelector("#mainScroll .content");if(!n)return;if(document.getElementById("licenseView")){hideLicenseView();return}n.classList.add("license-mode");const i=document.createElement("section");i.id="licenseView",i.className="license-view";const c=document.createElement("div");c.className="license-view-head";const r=document.createElement("button");r.type="button",r.className="btn btn-secondary btn-sm license-back-btn",r.setAttribute("aria-label",t("license.backToGallery")),r.setAttribute("title",t("license.backToGallery")),r.setAttribute("data-i18n-aria","license.backToGallery"),r.setAttribute("data-i18n-title","license.backToGallery");const l=document.createElement("span");l.className="icon icon-back",l.setAttribute("aria-hidden","true"),r.appendChild(l),r.addEventListener("click",hideLicenseView),c.appendChild(r),i.appendChild(c);const s=document.createElement("div");s.className="license-view-body",i.appendChild(s),n.appendChild(i);const E=document.getElementById("mainScroll");E&&(E.scrollTop=0),r.focus({preventScroll:!0});const o=document;function u(h,p){const d=o.createElement("h2");d.className="section-title";const a=o.createElement("a");return a.href=p,a.target="_blank",a.textContent=h,d.appendChild(a),d}function I(h){const p=o.createElement("p");return p.className="description",p.textContent=h,p}function g(h){const p=o.createElement("div");return p.className="license-content",p.textContent=h,p}function b(h,p){const d=o.createElement("p");d.className="license-link";const a=o.createElement("a");return a.href=h,a.target="_blank",a.textContent=p||t("license.viewFull"),d.appendChild(a),d}function w(h,p){const d=o.createElement("div");d.id="long-license",d.className="license-content";const a=o.createElement("div");a.id="long-license-summary",a.textContent=h,d.appendChild(a);const f=o.createElement("div");f.id="long-license-full",d.appendChild(f);const m=o.createElement("button");m.id="toggle-long-license",m.className="license-toggle-btn",m.textContent=t("common.expand"),d.appendChild(m);let y=!1;return m.addEventListener("click",async function(){if(y)a.style.display="block",f.style.display="none",m.textContent=t("common.expand"),y=!1;else{if(!f.textContent.trim())try{const R=await fetch(p);if(R.ok){const L=await R.text(),H=o.createElement("pre");H.className="license-full-text",H.textContent=L,f.appendChild(H)}else logError(t("log.category.license"),t("log.msg.licenseLoadFailedHttp",{status:R.status})),f.textContent=t("license.loadFailed"),f.style.color="red"}catch(R){logError(t("log.category.license"),t("log.msg.licenseLoadFailed",{msg:R.message||R})),f.textContent=t("license.loadFailed"),f.style.color="red"}a.style.display="none",f.style.display="block",m.textContent=t("common.collapse"),y=!0}}),d}const T=o.createElement("div");T.className="container";const C=o.createElement("h1");C.className="main-title",C.textContent=t("license.title"),T.appendChild(C);const O=o.createElement("div");O.appendChild(u("Image-Obfuscation-Tool","https://github.com/cnpxs1/Image-obfuscation-tool")),O.appendChild(I(t("license.toolDesc"))),O.appendChild(g(`MIT License

Copyright \xA9 2026-present cnpxs1

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`)),T.appendChild(O);const N=o.createElement("div");N.appendChild(u("Viewer.js","https://github.com/fengyuanchen/viewerjs")),N.appendChild(I(t("license.viewerDesc"))),N.appendChild(g(`The MIT License (MIT)

Copyright 2015-present Chen Fengyuan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`)),T.appendChild(N);const A=o.createElement("div");A.appendChild(u("fflate","https://github.com/101arrowz/fflate")),A.appendChild(I(t("license.fflateDesc"))),A.appendChild(g(`MIT License

Copyright (c) 2023 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`)),T.appendChild(A);const S=o.createElement("div");S.appendChild(u("Pickr","https://github.com/Simonwep/pickr")),S.appendChild(I(t("license.pickrDesc"))),S.appendChild(g(`MIT License

Copyright (c) 2018 - present Simon Reinisch

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`)),T.appendChild(S),s.appendChild(T)}function hideLicenseView(){const n=document.getElementById("licenseView");n&&n.remove();const e=document.querySelector("#mainScroll .content");e&&e.classList.remove("license-mode");const i=document.getElementById("mainScroll");i&&(i.scrollTop=0)}window.hideLicenseView=hideLicenseView;function parseColor(n){if(!n||typeof n!="string")return null;const e=n.trim();if(!e)return null;const i=o=>Math.max(0,Math.min(255,o)),c=o=>o.endsWith("%")?Math.round(parseFloat(o)*2.55):parseInt(o,10);let r,l,s;const E=e.match(/^#?([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/);if(E){let o=E[1];o.length===3&&(o=o[0]+o[0]+o[1]+o[1]+o[2]+o[2]),r=parseInt(o.substring(0,2),16),l=parseInt(o.substring(2,4),16),s=parseInt(o.substring(4,6),16)}else{const o=[/^rgba?\(\s*(\d+%?)\s*[, ]\s*(\d+%?)\s*[, ]\s*(\d+%?)\s*(?:[, ]\s*[\d.]+%?\s*)?\)$/i,/^(\d+%?)\s*,\s*(\d+%?)\s*,\s*(\d+%?)$/,/^(\d+%?)\s+(\d+%?)\s+(\d+%?)$/];let u=null;for(const I of o)if(u=e.match(I),u)break;u&&(r=c(u[1]),l=c(u[2]),s=c(u[3]))}return r!==void 0?{r:i(r),g:i(l),b:i(s)}:null}
