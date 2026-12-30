const ZIP_WORKER_RUNTIME=`
        self.onmessage = async function(e) {
            var data = e.data;
            try {
                var buffer = await data.file.arrayBuffer();
                var files = fflate.unzipSync(new Uint8Array(buffer), {
                    filter: function(info) {
                        var name = info.name;
                        if (name.slice(-1) === '/') return false;
                        var baseName = name.split('/').pop();
                        if (!baseName) return false;
                        var ext = name.split('.').pop().toLowerCase();
                        return data.validExtensions.indexOf(ext) !== -1;
                    }
                });
                var entries = [];
                var invalidNames = [];
                for (var name in files) {
                    if (!Object.prototype.hasOwnProperty.call(files, name)) continue;
                    var fileData = files[name];
                    var baseName = name.split('/').pop();
                    var ext = name.split('.').pop().toLowerCase();
                    if (!isValidImageBytes(fileData)) {
                        invalidNames.push(baseName);
                        continue;
                    }
                    var mime = data.mimeMap[ext] || 'application/octet-stream';
                    entries.push({
                        name: name,
                        baseName: baseName,
                        blob: new Blob([fileData], { type: mime })
                    });
                }
                self.postMessage({ entries: entries, invalidNames: invalidNames });
            } catch (err) {
                self.postMessage({ error: String((err && err.message) || err), code: 'ZIP_WORKER_DECOMPRESS' });
            }
        };
    `,ZIP_ENTRY_WORKER_RUNTIME=`
        async function inflateZipEntry(compressed, size) {
            if (typeof DecompressionStream === 'function') {
                try {
                    var stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
                    var inflated = new Uint8Array(await new Response(stream).arrayBuffer());
                    if (inflated.byteLength === size) return inflated;
                } catch (_) { /* \u539F\u751F\u89E3\u538B\u4E0D\u53EF\u7528\u6216\u5931\u8D25\u65F6\u56DE\u9000 fflate */ }
            }
            return fflate.inflateSync(compressed, { out: new Uint8Array(size) });
        }

        self.onmessage = async function(e) {
            var data = e.data;
            try {
                var entries = [];
                var invalid = [];
                for (var i = 0; i < data.entries.length; i++) {
                    var item = data.entries[i];
                    var headerBuf = await data.file.slice(item.localOffset, item.localOffset + 30).arrayBuffer();
                    if (headerBuf.byteLength !== 30) throw new Error('invalid local file header');
                    var header = new DataView(headerBuf);
                    if (header.getUint32(0, true) !== 0x04034b50) throw new Error('invalid local file header');
                    var dataOffset = item.localOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
                    var compressed = new Uint8Array(await data.file.slice(dataOffset, dataOffset + item.compressedSize).arrayBuffer());
                    var output;
                    if (item.method === 0) {
                        output = compressed;
                    } else if (item.method === 8) {
                        output = await inflateZipEntry(compressed, item.uncompressedSize);
                    } else {
                        throw new Error('unsupported compression method');
                    }
                    if (output.byteLength !== item.uncompressedSize) throw new Error('uncompressed size mismatch');
                    if (!isValidImageBytes(output)) {
                        invalid.push({ index: item.index, baseName: item.baseName });
                        continue;
                    }
                    entries.push({
                        index: item.index,
                        name: item.name,
                        baseName: item.baseName,
                        blob: new Blob([output], { type: item.mime })
                    });
                }
                self.postMessage({ entries: entries, invalid: invalid });
            } catch (err) {
                self.postMessage({ error: String((err && err.message) || err), code: 'ZIP_WORKER_DECOMPRESS' });
            }
        };
    `;function buildZipWorkerSource(i){if(typeof isValidImageBytes!="function")return"";const r="const isValidImageBytes = "+isValidImageBytes.toString()+`;
`+(i||ZIP_WORKER_RUNTIME),e=document.getElementById("fflate-inline");if(e&&e.textContent)return e.textContent+`
`+r;const a=window.fflateResources&&window.fflateResources.loadedUrl;if(!a||a==="inline")return"";try{const s=new URL(a,location.href).href;return"importScripts("+JSON.stringify(s)+`);
`+r}catch{return""}}function createZipWorkerTask(i,r){let e=!1;return{fail:function(s,d){if(e)return;e=!0,i();const w=s instanceof Error?s:new Error(String(s));w.code=d,r(w)},isSettled:function(){return e},finish:function(){return e?!1:(e=!0,i(),!0)}}}function attachZipWorkerErrorHandlers(i,r){i.onerror=function(e){r(new Error(e&&e.message||"zip worker failed"),"ZIP_WORKER_FAILED")},i.onmessageerror=function(){r(new Error("zip worker message error"),"ZIP_WORKER_FAILED")}}function unzipWithWorker(i){return new Promise(function(r,e){if(!BrowserSupport.canTry("zip")){const m=new Error("zip worker unavailable");m.code="ZIP_WORKER_UNAVAILABLE",e(m);return}const a=buildZipWorkerSource();if(!a){const m=new Error("zip worker source unavailable");m.code="ZIP_WORKER_UNAVAILABLE",e(m);return}let s="",d;try{s=URL.createObjectURL(new Blob([a],{type:"application/javascript"})),d=new Worker(s)}catch{s&&URL.revokeObjectURL(s);const c=new Error("zip worker creation failed");c.code="ZIP_WORKER_UNAVAILABLE",e(c);return}const h=createZipWorkerTask(function(){d&&(d.terminate(),d=null),s&&(URL.revokeObjectURL(s),s="")},e);d.onmessage=function(m){if(h.isSettled())return;const c=m.data||{};if(c.error){h.fail(new Error(c.error),c.code||"ZIP_WORKER_FAILED");return}if(!Array.isArray(c.entries)){h.fail(new Error("invalid zip worker result"),"ZIP_WORKER_FAILED");return}h.finish()&&(BrowserSupport.markAvailable("zip"),r({entries:c.entries,invalidNames:Array.isArray(c.invalidNames)?c.invalidNames:[]}))},attachZipWorkerErrorHandlers(d,h.fail);try{d.postMessage({file:i,validExtensions:VALID_EXTENSIONS,mimeMap:MIME_MAP})}catch(m){h.fail(m,"ZIP_WORKER_FAILED")}})}async function readZipDirectoryForParallel(i){try{if(i.size<22)return null;const r=Math.min(i.size,65558),e=new Uint8Array(await i.slice(i.size-r).arrayBuffer());let a=-1;for(let g=e.length-22;g>=0;g--)if(e[g]===80&&e[g+1]===75&&e[g+2]===5&&e[g+3]===6){a=g;break}if(a<0)return null;const s=new DataView(e.buffer,e.byteOffset,e.byteLength),d=s.getUint16(a+10,!0),w=s.getUint32(a+12,!0),h=s.getUint32(a+16,!0);if(d===65535||w===4294967295||h===4294967295||w===0||h+w>i.size)return null;const m=new Uint8Array(await i.slice(h,h+w).arrayBuffer());if(m.byteLength!==w)return null;const c=new DataView(m.buffer,m.byteOffset,m.byteLength),b=new TextDecoder,_=Object.create(null),y=[];let n=0;for(let g=0;g<d;g++){if(n+46>w||c.getUint32(n,!0)!==33639248)return null;const v=c.getUint16(n+8,!0),S=c.getUint16(n+10,!0),l=c.getUint32(n+20,!0),o=c.getUint32(n+24,!0),f=c.getUint16(n+28,!0),I=c.getUint16(n+30,!0),u=c.getUint16(n+32,!0),p=c.getUint32(n+42,!0);if(v%2===1||l===4294967295||o===4294967295||p===4294967295)return null;const z=n+46+f+I+u;if(z>w)return null;const R=m.subarray(n+46,n+46+f);let A;if(Math.floor(v/2048)%2===1)A=b.decode(R);else{A="";for(let E=0;E<R.length;E++)A+=String.fromCharCode(R[E])}if(Object.prototype.hasOwnProperty.call(_,A))return null;if(_[A]=!0,!A.endsWith("/")){const E=A.split(".").pop()?.toLowerCase()||"";if(VALID_EXTENSIONS.includes(E)){const L=A.split("/").pop();if(L){if(S!==0&&S!==8||p+30+l>i.size)return null;y.push({name:A,baseName:L,ext:E,mime:MIME_MAP[E]||"application/octet-stream",method:S,compressedSize:l,uncompressedSize:o,localOffset:p,index:y.length})}}}n=z}return y}catch{return null}}function unzipEntriesWithWorkers(i,r){return new Promise(function(e,a){const s=Math.min(4,navigator.hardwareConcurrency||2,r.length);if(s<2){const l=new Error("parallel zip workers unavailable");l.code="ZIP_PARALLEL_UNAVAILABLE",a(l);return}const d=buildZipWorkerSource(ZIP_ENTRY_WORKER_RUNTIME);if(!d){const l=new Error("zip worker source unavailable");l.code="ZIP_WORKER_UNAVAILABLE",a(l);return}const w=Array.from({length:s},function(){return[]}),h=new Array(s).fill(0),m=r.slice().sort(function(l,o){return o.uncompressedSize-l.uncompressedSize});for(const l of m){let o=0;for(let f=1;f<s;f++)h[f]<h[o]&&(o=f);w[o].push(l),h[o]+=l.uncompressedSize}let c="";const b=[],_=function(){for(let l=0;l<b.length;l++)try{b[l].terminate()}catch{}c&&(URL.revokeObjectURL(c),c="")},y=createZipWorkerTask(_,a);try{c=URL.createObjectURL(new Blob([d],{type:"application/javascript"}));for(let l=0;l<s;l++)b.push(new Worker(c))}catch{_();const o=new Error("parallel zip worker creation failed");o.code="ZIP_WORKER_UNAVAILABLE",a(o);return}const n=new Array(r.length).fill(null),g=new Array(r.length).fill(null);let v=s;const S=function(l){if(y.isSettled())return;const o=l.data||{};if(o.error){y.fail(new Error(o.error),o.code||"ZIP_WORKER_DECOMPRESS");return}if(!Array.isArray(o.entries)||!Array.isArray(o.invalid)){y.fail(new Error("invalid zip worker result"),"ZIP_WORKER_FAILED");return}for(let u=0;u<o.entries.length;u++){const p=o.entries[u];if(!p||typeof p.index!="number"||p.index<0||p.index>=r.length){y.fail(new Error("invalid zip worker entry"),"ZIP_WORKER_FAILED");return}n[p.index]=p}for(let u=0;u<o.invalid.length;u++){const p=o.invalid[u];if(!p||typeof p.index!="number"||p.index<0||p.index>=r.length){y.fail(new Error("invalid zip worker result"),"ZIP_WORKER_FAILED");return}g[p.index]=p.baseName}if(v--,v>0||!y.finish())return;const f=[],I=[];for(let u=0;u<r.length;u++)g[u]!==null&&I.push(g[u]),n[u]&&f.push({name:n[u].name,baseName:n[u].baseName,blob:n[u].blob});e({entries:f,invalidNames:I})};for(let l=0;l<s;l++){const o=b[l];o.onmessage=S,attachZipWorkerErrorHandlers(o,y.fail);try{o.postMessage({file:i,entries:w[l]})}catch(f){y.fail(f,"ZIP_WORKER_FAILED");return}}})}async function unzipImagesWithWorkers(i){if(!BrowserSupport.canTry("zip")){const r=new Error("zip worker unavailable");throw r.code="ZIP_WORKER_UNAVAILABLE",r}try{const r=await readZipDirectoryForParallel(i);if(r&&r.length>=4){let e=0;for(let a=0;a<r.length;a++)e+=r[a].uncompressedSize;if(e>=8*1024*1024&&(navigator.hardwareConcurrency||2)>=2){const a=await unzipEntriesWithWorkers(i,r);return BrowserSupport.markAvailable("zip"),a}}}catch{}return unzipWithWorker(i)}async function probeZipWorker(){if(typeof fflate>"u")try{await Promise.race([window.fflateResources.promise,new Promise((i,r)=>setTimeout(()=>r(new Error("fflate timeout")),12e3))])}catch{return!1}if(typeof fflate>"u"||!BrowserSupport.canTry("zip"))return!1;try{const i=new Uint8Array([137,80,78,71]),r=fflate.zipSync({"worker-probe.png":[i,{level:0}]}),e=await unzipImagesWithWorkers(new Blob([r],{type:"application/zip"}));return e.entries.length===1&&e.entries[0].baseName==="worker-probe.png"&&e.entries[0].blob instanceof Blob&&e.entries[0].blob.size===i.length}catch{return!1}}BrowserSupport.registerProbe("zip",probeZipWorker);async function importZip(i,r={}){if(typeof fflate>"u")try{await Promise.race([window.fflateResources.promise,new Promise((e,a)=>setTimeout(()=>a(new Error(t("log.zip.timeout",{sec:12}))),12e3))])}catch{const a=t("log.zip.notLoaded",{name:i.name});return logError(t("log.zip.label"),a),{added:0,errors:[{name:i.name,error:a}]}}batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.parsingZip");try{let e=null;if(BrowserSupport.canTry("zip"))try{e=await unzipImagesWithWorkers(i)}catch(n){(n.code==="ZIP_WORKER_UNAVAILABLE"||n.code==="ZIP_WORKER_FAILED")&&(BrowserSupport.disable("zip"),logWarn(i.name,t("log.import.workerFallback",{msg:n.message||n.code||t("error.unknown")})))}const a=[],s=[];let d=0;if(e){for(const n of e.invalidNames)s.push({name:n,error:t("log.import.invalidImageContent")}),d++;for(const n of e.entries)a.push({file:new File([n.blob],n.baseName,{type:n.blob.type}),baseName:n.baseName});e=null}else{const n=new Uint8Array(await i.arrayBuffer()),g=await new Promise((v,S)=>fflate.unzip(n,(l,o)=>l?S(l):v(o)));for(const[v,S]of Object.entries(g)){if(v.endsWith("/"))continue;const l=v.split(".").pop()?.toLowerCase();if(!VALID_EXTENSIONS.includes(l))continue;const o=v.split("/").pop();if(!o)continue;if(!isValidImageBytes(S)){s.push({name:o,error:t("log.import.invalidImageContent")}),d++;continue}const f=MIME_MAP[l]||"application/octet-stream";a.push({file:new File([S],o,{type:f}),baseName:o})}}if(d>0&&logWarn(i.name,t("log.import.invalidEntriesSkipped",{n:d})),a.length===0)return showTempStatus(t("zip.noImages"),3e3),{added:0,errors:s};batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.addingZip",{n:a.length});const w=new Array(a.length);let h=0,m=0;const c=async function(){for(;;){const n=h++;if(n>=a.length)return;const g=a[n];try{w[n]=await prepareImageData(g.file)}catch(v){s.push({name:g.baseName,error:v.message}),logError(g.baseName,t("log.common.addFailed",{msg:v.message}))}g.file=null,m++,updateProgressStatus(batchStatusEl,m,a.length,"action.add")}},b=[],_=Math.min(4,a.length);for(let n=0;n<_;n++)b.push(c());await Promise.all(b);const y=w.filter(Boolean);return commitImageBatch(y),r.suppressAddedToast||showTempStatus(t("zip.added",{n:y.length,extra:s.length?t("zip.addedFailedPart",{n:s.length}):""}),3e3),{added:y.length,errors:s}}catch(e){return showTempStatus(t("zip.extractFailed",{msg:e.message}),3e3),logError(i.name,t("log.import.extractFailed",{msg:e.message})),{added:0,errors:[{name:i.name,error:e.message}]}}}async function saveImagesAsZip(i){if(typeof fflate>"u"){logError(t("log.zip.label"),t("log.zip.unavailable")),showTempStatus(t("zip.packUnavailable"),3e3);return}const r=guardEmptySelection();if(!r)return;batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.preparingZip",{n:r.length});const e=i.toLowerCase(),a=e==="webp"?await isWebPSupported():!1,s=[];let d=null,w=function(){};const h=new Promise(function(f){w=function(){f()}}),m=new fflate.Zip((f,I)=>{if(f){d=f,w();return}s.push(I)});let c=0,b=0;const _=new Set,y=navigator.hardwareConcurrency||2,n=e==="png"||e==="jpg"||e==="jpeg"||e==="webp",v=Math.min(e==="bmp"?2:4,Math.max(1,Math.floor(y/2)));let S=0;const l=function(f,I){if(n){const p=new fflate.ZipPassThrough(f);return m.add(p),p.push(I,!0),Promise.resolve()}if(I.length>=16e4)return new Promise((p,z)=>{const R=new fflate.AsyncZipDeflate(f,{level:1});m.add(R);const A=R.ondata;R.ondata=function(E,L,k){if(!A){z(new Error(t("log.zip.internalError")));return}A.call(this,E,L,k),E?z(E):k&&p()},R.push(I,!0)});const u=new fflate.ZipDeflate(f,{level:1});return m.add(u),u.push(I,!0),Promise.resolve()},o=new Set;for(let f=0;f<r.length;f++){for(;o.size>=v&&!d;)await Promise.race([Promise.race(o),h]);if(d)break;S++,(S%5===0||S===r.length)&&updateProgressStatus(batchStatusEl,S,r.length,"action.compress");const I=r[f],u=images.find(p=>p.id===I);if(!u){b++;continue}try{let p=await storage.getCurrent(u.id);if(!p){b++,logError(u.name,t("error.dataMissing"));continue}if(e==="webp"&&!a){b++,logError(u.name,t("error.webpUnsupported"));continue}const z=await convertImageBlob(p,e);p=null;const R=getOutputExtension(e),A=getStatusInfo(u.scrambleLevel).suffix;let E=`${u.name.replace(/\.[^/.]+$/,"").replace(/[\\/:*?"<>|]/g,"_")}_${A}.${R}`;if(_.has(E)){let P=2;const x=E.slice(0,-(R.length+1));for(;_.has(`${x}_${P}.${R}`);)P++;E=`${x}_${P}.${R}`}_.add(E);const L=await z.arrayBuffer(),k=new Uint8Array(L);let O;O=l(E,k).then(function(){c++},function(P){b++,logError(u.name,t("log.zip.failed",{msg:P&&P.message||t("error.unknown")}))}).finally(function(){o.delete(O)}),o.add(O)}catch(p){b++,logError(u.name,t("log.zip.failed",{msg:p.message||t("error.unknown")}))}}if(d)try{m.terminate()}catch{}else if(await Promise.race([Promise.all(o),h]),d)try{m.terminate()}catch{}if(d){showTempStatus(t("zip.streamError"),3e3);return}if(c===0){showTempStatus(t("zip.noImagesToPack"),3e3);return}batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.finishingZip"),await new Promise(f=>setTimeout(f,10));try{m.end();const f=new Blob(s,{type:"application/zip"});s.length=0;const I=new Date().toISOString().slice(0,19).replace(/:/g,"-");downloadBlob(f,t("zip.fileNamePrefix")+"_"+I+".zip"),showTempStatus(t("zip.packDone",{n:c,extra:b?t("zip.packFailedPart",{n:b}):""}),3e3)}catch(f){showTempStatus(t("zip.createFailed",{msg:f.message}),3e3),logError(t("log.zip.label"),t("log.zip.createFailed",{msg:f.message}))}}
