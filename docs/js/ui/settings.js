function blobMayHaveTransparency(n){return n==="image/png"||n==="image/webp"||n==="image/gif"}let opaqueBackgroundColor="#ffffff",imageQuality=1,colorPickerInstance=null,colorPickerResizeObserver=null;function handleColorChange(n){updateColorInputs(n),updateColorPreview(n.hexString),opaqueBackgroundColor=n.hexString}function createColorPicker(n){const i=new iro.ColorPicker("#color-picker-box",n);i.on("color:change",handleColorChange);const s=i.color;return updateColorInputs(s),updateColorPreview(s.hexString),i}function disposeColorPicker(){colorPickerInstance&&(colorPickerInstance.off("color:change",handleColorChange),colorPickerInstance=null)}function disconnectColorPicker(){colorPickerResizeObserver&&(colorPickerResizeObserver.disconnect(),colorPickerResizeObserver=null)}function initColorPicker(){if(useIroJs){if(typeof window.iro>"u"||typeof iro.ColorPicker!="function"){logWarn(t("log.category.color"),t("log.msg.iroNotLoaded"));return}try{colorPickerResizeObserver&&(colorPickerResizeObserver.disconnect(),colorPickerResizeObserver=null),disposeColorPicker();const n={width:200,borderWidth:1,borderColor:"#ddd",containerStyle:"border-radius: 0;"},i=[{component:iro.ui.Box},{component:iro.ui.Slider,options:{sliderType:"hue"}}];colorPickerInstance=createColorPicker({...n,layoutDirection:"horizontal",layout:i,color:opaqueBackgroundColor}),logLog(t("log.msg.colorPickerInitSuccess"));let s=!1;const c=document.getElementById("color-picker-box")?.parentElement;c&&(colorPickerResizeObserver=new ResizeObserver(()=>{const o=c.clientHeight>250;if(o===s)return;s=o;const r=colorPickerInstance.color.hsv;disposeColorPicker(),document.getElementById("color-picker-box").innerHTML="",colorPickerInstance=createColorPicker({...n,layoutDirection:o?"vertical":"horizontal",layout:i,color:r})}),colorPickerResizeObserver.observe(c))}catch(n){logError(t("log.category.color"),t("log.msg.colorPickerInitFailed",{msg:n.message||n}))}}}function updateColorInputs(n){const i=document.getElementById("hex-input"),s=document.getElementById("rgb-r-input"),c=document.getElementById("rgb-g-input"),o=document.getElementById("rgb-b-input"),r=document.activeElement;let l,h,e,a;if(n)l=n.hexString,h=n.rgb.r,e=n.rgb.g,a=n.rgb.b;else if(colorPickerInstance&&colorPickerInstance.color)l=colorPickerInstance.color.hexString,h=colorPickerInstance.color.rgb.r,e=colorPickerInstance.color.rgb.g,a=colorPickerInstance.color.rgb.b;else{l=opaqueBackgroundColor||"#FFFFFF";const u=/^#?([a-f\d])([a-f\d])([a-f\d])$/i.exec(l);u&&(l="#"+u[1]+u[1]+u[2]+u[2]+u[3]+u[3]);const I=/^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(l);I&&(h=parseInt(I[1],16),e=parseInt(I[2],16),a=parseInt(I[3],16))}l!==void 0&&i&&r!==i&&(i.value=l),h!==void 0&&s&&r!==s&&(s.value=h),e!==void 0&&c&&r!==c&&(c.value=e),a!==void 0&&o&&r!==o&&(o.value=a)}function updateColorPreview(n){const i=document.getElementById("color-preview");i&&(i.style.backgroundColor=n)}function updateColorFromHex(n){/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/.test(n)&&(colorPickerInstance&&colorPickerInstance.color.set(n),opaqueBackgroundColor=n,updateColorPreview(n))}function updateColorFromRgb(){const n=document.getElementById("rgb-r-input"),i=document.getElementById("rgb-g-input"),s=document.getElementById("rgb-b-input");if(!n||!i||!s)return;const c=parseInt(n.value)||0,o=parseInt(i.value)||0,r=parseInt(s.value)||0;if(c>=0&&c<=255&&o>=0&&o<=255&&r>=0&&r<=255){const l="#"+[c,o,r].map(h=>h.toString(16).padStart(2,"0")).join("");colorPickerInstance&&colorPickerInstance.color.set({r:c,g:o,b:r}),opaqueBackgroundColor=l,updateColorPreview(l)}}function showLicenseInfo(){const n=document.querySelector("#mainScroll .content");if(!n)return;const i=document.getElementById("licenseView");if(i){i.scrollIntoView({block:"start"});return}n.classList.add("license-mode");const s=document.createElement("section");s.id="licenseView",s.className="license-view";const c=document.createElement("div");c.className="license-view-head";const o=document.createElement("button");o.type="button",o.className="btn btn-secondary btn-sm license-back-btn",o.setAttribute("aria-label",t("license.backToGallery")),o.setAttribute("title",t("license.backToGallery")),o.setAttribute("data-i18n-aria","license.backToGallery"),o.setAttribute("data-i18n-title","license.backToGallery");const r=document.createElement("span");r.className="icon icon-back",r.setAttribute("aria-hidden","true"),o.appendChild(r),o.addEventListener("click",hideLicenseView),c.appendChild(o),s.appendChild(c);const l=document.createElement("div");l.className="license-view-body",s.appendChild(l),n.appendChild(s);const h=document.getElementById("mainScroll");h&&(h.scrollTop=0),o.focus({preventScroll:!0});const e=document;function a(E,f){const p=e.createElement("h2");p.className="section-title";const d=e.createElement("a");return d.href=f,d.target="_blank",d.textContent=E,p.appendChild(d),p}function u(E){const f=e.createElement("p");return f.className="description",f.textContent=E,f}function I(E){const f=e.createElement("div");return f.className="license-content",f.textContent=E,f}function L(E,f){const p=e.createElement("p");p.className="license-link";const d=e.createElement("a");return d.href=E,d.target="_blank",d.textContent=f||t("license.viewFull"),p.appendChild(d),p}function w(E,f){const p=e.createElement("div");p.id="long-license",p.className="license-content";const d=e.createElement("div");d.id="long-license-summary",d.textContent=E,p.appendChild(d);const m=e.createElement("div");m.id="long-license-full",p.appendChild(m);const T=e.createElement("button");T.id="toggle-long-license",T.className="license-toggle-btn",T.textContent=t("common.expand"),p.appendChild(T);let A=!1;return T.addEventListener("click",async function(){if(A)d.style.display="block",m.style.display="none",T.textContent=t("common.expand"),A=!1;else{if(!m.textContent.trim())try{const b=await fetch(f);if(b.ok){const F=await b.text(),y=e.createElement("pre");y.className="license-full-text",y.textContent=F,m.appendChild(y)}else logError(t("log.category.license"),t("log.msg.licenseLoadFailedHttp",{status:b.status})),m.textContent=t("license.loadFailed"),m.style.color="red"}catch(b){logError(t("log.category.license"),t("log.msg.licenseLoadFailed",{msg:b.message||b})),m.textContent=t("license.loadFailed"),m.style.color="red"}d.style.display="none",m.style.display="block",T.textContent=t("common.collapse"),A=!0}}),p}const g=e.createElement("div");g.className="container";const C=e.createElement("h1");C.className="main-title",C.textContent=t("license.title"),g.appendChild(C);const R=e.createElement("div");R.appendChild(a("Image-Obfuscation-Tool","https://github.com/cnpxs1/Image-obfuscation-tool")),R.appendChild(u(t("license.toolDesc"))),R.appendChild(I(`MIT License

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
SOFTWARE.`)),g.appendChild(R);const N=e.createElement("div");N.appendChild(a("Viewer.js","https://github.com/fengyuanchen/viewerjs")),N.appendChild(u(t("license.viewerDesc"))),N.appendChild(I(`The MIT License (MIT)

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
THE SOFTWARE.`)),g.appendChild(N);const S=e.createElement("div");S.appendChild(a("fflate","https://github.com/101arrowz/fflate")),S.appendChild(u(t("license.fflateDesc"))),S.appendChild(I(`MIT License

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
SOFTWARE.`)),g.appendChild(S);const O=e.createElement("div");O.appendChild(a("iro.js","https://github.com/jaames/iro.js")),O.appendChild(u(t("license.iroDesc"))),O.appendChild(L("https://www.mozilla.org/en-US/MPL/2.0/",t("license.fullMpl"))),O.appendChild(w(`Mozilla Public License Version 2.0
==================================

...

Exhibit A - Source Code Form License Notice
-------------------------------------------

  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at http://mozilla.org/MPL/2.0/.

If it is not possible or desirable to put the notice in a particular
file, then You may include the notice in a location (such as a LICENSE
file in a relevant directory) where a recipient would be likely to look
for such a notice.

You may add additional accurate notices of copyright ownership.

Exhibit B - "Incompatible With Secondary Licenses" Notice
---------------------------------------------------------

  This Source Code Form is "Incompatible With Secondary Licenses", as
  defined by the Mozilla Public License, v. 2.0.`,"./assets/irojs/LICENSE")),g.appendChild(O),l.appendChild(g)}function hideLicenseView(){const n=document.getElementById("licenseView");n&&n.remove();const i=document.querySelector("#mainScroll .content");i&&i.classList.remove("license-mode");const s=document.getElementById("mainScroll");s&&(s.scrollTop=0)}window.hideLicenseView=hideLicenseView;function parseColor(n){if(!n||typeof n!="string")return null;const i=n.trim();if(!i)return null;const s=e=>Math.max(0,Math.min(255,e)),c=e=>e.endsWith("%")?Math.round(parseFloat(e)*2.55):parseInt(e,10);let o,r,l;const h=i.match(/^#?([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/);if(h){let e=h[1];e.length===3&&(e=e[0]+e[0]+e[1]+e[1]+e[2]+e[2]),o=parseInt(e.substring(0,2),16),r=parseInt(e.substring(2,4),16),l=parseInt(e.substring(4,6),16)}else{const e=[/^rgba?\(\s*(\d+%?)\s*[, ]\s*(\d+%?)\s*[, ]\s*(\d+%?)\s*(?:[, ]\s*[\d.]+%?\s*)?\)$/i,/^(\d+%?)\s*,\s*(\d+%?)\s*,\s*(\d+%?)$/,/^(\d+%?)\s+(\d+%?)\s+(\d+%?)$/];let a=null;for(const u of e)if(a=i.match(u),a)break;a&&(o=c(a[1]),r=c(a[2]),l=c(a[3]))}return o!==void 0?{r:s(o),g:s(r),b:s(l)}:null}
