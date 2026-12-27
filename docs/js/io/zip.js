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
    `;function buildZipWorkerSource(f){if(typeof isValidImageBytes!="function")return"";const n="const isValidImageBytes = "+isValidImageBytes.toString()+`;
`+(f||ZIP_WORKER_RUNTIME),r=document.getElementById("fflate-inline");if(r&&r.textContent)return r.textContent+`
`+n;const s=window.fflateResources&&window.fflateResources.loadedUrl;if(!s||s==="inline")return"";try{const m=new URL(s,location.href).href;return"importScripts("+JSON.stringify(m)+`);
`+n}catch{return""}}function unzipWithWorker(f){return new Promise(function(n,r){if(!BrowserSupport.canTry("zip")){const a=new Error("zip worker unavailable");a.code="ZIP_WORKER_UNAVAILABLE",r(a);return}const s=buildZipWorkerSource();if(!s){const a=new Error("zip worker source unavailable");a.code="ZIP_WORKER_UNAVAILABLE",r(a);return}let m="",d;try{m=URL.createObjectURL(new Blob([s],{type:"application/javascript"})),d=new Worker(m)}catch{m&&URL.revokeObjectURL(m);const u=new Error("zip worker creation failed");u.code="ZIP_WORKER_UNAVAILABLE",r(u);return}let h=!1;const v=function(){d&&(d.terminate(),d=null),m&&(URL.revokeObjectURL(m),m="")},g=function(a,u){if(h)return;h=!0,v();const o=a instanceof Error?a:new Error(String(a));o.code=u,r(o)};d.onmessage=function(a){if(h)return;const u=a.data||{};if(u.error){g(new Error(u.error),u.code||"ZIP_WORKER_FAILED");return}if(!Array.isArray(u.entries)){g(new Error("invalid zip worker result"),"ZIP_WORKER_FAILED");return}h=!0,v(),BrowserSupport.markAvailable("zip"),n({entries:u.entries,invalidNames:Array.isArray(u.invalidNames)?u.invalidNames:[]})},d.onerror=function(a){g(new Error(a&&a.message||"zip worker failed"),"ZIP_WORKER_FAILED")},d.onmessageerror=function(){g(new Error("zip worker message error"),"ZIP_WORKER_FAILED")};try{d.postMessage({file:f,validExtensions:VALID_EXTENSIONS,mimeMap:MIME_MAP})}catch(a){g(a,"ZIP_WORKER_FAILED")}})}async function readZipDirectoryForParallel(f){try{if(f.size<22)return null;const n=Math.min(f.size,65558),r=new Uint8Array(await f.slice(f.size-n).arrayBuffer());let s=-1;for(let w=r.length-22;w>=0;w--)if(r[w]===80&&r[w+1]===75&&r[w+2]===5&&r[w+3]===6){s=w;break}if(s<0)return null;const m=new DataView(r.buffer,r.byteOffset,r.byteLength),d=m.getUint16(s+10,!0),h=m.getUint32(s+12,!0),v=m.getUint32(s+16,!0);if(d===65535||h===4294967295||v===4294967295||h===0||v+h>f.size)return null;const g=new Uint8Array(await f.slice(v,v+h).arrayBuffer());if(g.byteLength!==h)return null;const a=new DataView(g.buffer,g.byteOffset,g.byteLength),u=new TextDecoder,o=Object.create(null),I=[];let l=0;for(let w=0;w<d;w++){if(l+46>h||a.getUint32(l,!0)!==33639248)return null;const R=a.getUint16(l+8,!0),E=a.getUint16(l+10,!0),z=a.getUint32(l+20,!0),i=a.getUint32(l+24,!0),e=a.getUint16(l+28,!0),p=a.getUint16(l+30,!0),S=a.getUint16(l+32,!0),c=a.getUint32(l+42,!0);if(R%2===1||z===4294967295||i===4294967295||c===4294967295)return null;const y=l+46+e+p+S;if(y>h)return null;const A=g.subarray(l+46,l+46+e);let _;if(Math.floor(R/2048)%2===1)_=u.decode(A);else{_="";for(let b=0;b<A.length;b++)_+=String.fromCharCode(A[b])}if(Object.prototype.hasOwnProperty.call(o,_))return null;if(o[_]=!0,!_.endsWith("/")){const b=_.split(".").pop()?.toLowerCase()||"";if(VALID_EXTENSIONS.includes(b)){const L=_.split("/").pop();if(L){if(E!==0&&E!==8||c+30+z>f.size)return null;I.push({name:_,baseName:L,ext:b,mime:MIME_MAP[b]||"application/octet-stream",method:E,compressedSize:z,uncompressedSize:i,localOffset:c,index:I.length})}}}l=y}return I}catch{return null}}function unzipEntriesWithWorkers(f,n){return new Promise(function(r,s){const m=Math.min(4,navigator.hardwareConcurrency||2,n.length);if(m<2){const i=new Error("parallel zip workers unavailable");i.code="ZIP_PARALLEL_UNAVAILABLE",s(i);return}const d=buildZipWorkerSource(ZIP_ENTRY_WORKER_RUNTIME);if(!d){const i=new Error("zip worker source unavailable");i.code="ZIP_WORKER_UNAVAILABLE",s(i);return}const h=Array.from({length:m},function(){return[]}),v=new Array(m).fill(0),g=n.slice().sort(function(i,e){return e.uncompressedSize-i.uncompressedSize});for(const i of g){let e=0;for(let p=1;p<m;p++)v[p]<v[e]&&(e=p);h[e].push(i),v[e]+=i.uncompressedSize}let a="";const u=[];let o=!1;const I=function(){for(let i=0;i<u.length;i++)try{u[i].terminate()}catch{}a&&(URL.revokeObjectURL(a),a="")},l=function(i,e){if(o)return;o=!0,I();const p=i instanceof Error?i:new Error(String(i));p.code=e,s(p)};try{a=URL.createObjectURL(new Blob([d],{type:"application/javascript"}));for(let i=0;i<m;i++)u.push(new Worker(a))}catch{I();const e=new Error("parallel zip worker creation failed");e.code="ZIP_WORKER_UNAVAILABLE",s(e);return}const w=new Array(n.length).fill(null),R=new Array(n.length).fill(null);let E=m;const z=function(i){if(o)return;const e=i.data||{};if(e.error){l(new Error(e.error),e.code||"ZIP_WORKER_DECOMPRESS");return}if(!Array.isArray(e.entries)||!Array.isArray(e.invalid)){l(new Error("invalid zip worker result"),"ZIP_WORKER_FAILED");return}for(let c=0;c<e.entries.length;c++){const y=e.entries[c];if(!y||typeof y.index!="number"||y.index<0||y.index>=n.length){l(new Error("invalid zip worker entry"),"ZIP_WORKER_FAILED");return}w[y.index]=y}for(let c=0;c<e.invalid.length;c++){const y=e.invalid[c];if(!y||typeof y.index!="number"||y.index<0||y.index>=n.length){l(new Error("invalid zip worker result"),"ZIP_WORKER_FAILED");return}R[y.index]=y.baseName}if(E--,E>0)return;o=!0,I();const p=[],S=[];for(let c=0;c<n.length;c++)R[c]!==null&&S.push(R[c]),w[c]&&p.push({name:w[c].name,baseName:w[c].baseName,blob:w[c].blob});r({entries:p,invalidNames:S})};for(let i=0;i<m;i++){const e=u[i];e.onmessage=z,e.onerror=function(p){l(new Error(p&&p.message||"zip worker failed"),"ZIP_WORKER_FAILED")},e.onmessageerror=function(){l(new Error("zip worker message error"),"ZIP_WORKER_FAILED")};try{e.postMessage({file:f,entries:h[i]})}catch(p){l(p,"ZIP_WORKER_FAILED");return}}})}async function unzipImagesWithWorkers(f){if(!BrowserSupport.canTry("zip")){const n=new Error("zip worker unavailable");throw n.code="ZIP_WORKER_UNAVAILABLE",n}try{const n=await readZipDirectoryForParallel(f);if(n&&n.length>=4){let r=0;for(let s=0;s<n.length;s++)r+=n[s].uncompressedSize;if(r>=8*1024*1024&&(navigator.hardwareConcurrency||2)>=2){const s=await unzipEntriesWithWorkers(f,n);return BrowserSupport.markAvailable("zip"),s}}}catch{}return unzipWithWorker(f)}async function probeZipWorker(){if(typeof fflate>"u")try{await Promise.race([window.fflateResources.promise,new Promise((f,n)=>setTimeout(()=>n(new Error("fflate timeout")),12e3))])}catch{return!1}if(typeof fflate>"u"||!BrowserSupport.canTry("zip"))return!1;try{const f=new Uint8Array([137,80,78,71]),n=fflate.zipSync({"worker-probe.png":[f,{level:0}]}),r=await unzipImagesWithWorkers(new Blob([n],{type:"application/zip"}));return r.entries.length===1&&r.entries[0].baseName==="worker-probe.png"&&r.entries[0].blob instanceof Blob&&r.entries[0].blob.size===f.length}catch{return!1}}BrowserSupport.registerProbe("zip",probeZipWorker);async function importZip(f){if(typeof fflate>"u")try{await Promise.race([window.fflateResources.promise,new Promise((n,r)=>setTimeout(()=>r(new Error(t("log.msg.fflateTimeout",{sec:12}))),12e3))])}catch{return logError(f.name,t("log.msg.fflateNotLoaded")),{added:0,errors:[{name:f.name,error:t("log.msg.fflateLoadError")}]}}batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.parsingZip");try{let n=null;if(BrowserSupport.canTry("zip"))try{n=await unzipImagesWithWorkers(f)}catch(o){(o.code==="ZIP_WORKER_UNAVAILABLE"||o.code==="ZIP_WORKER_FAILED")&&BrowserSupport.disable("zip")}const r=[],s=[];if(n){for(const o of n.invalidNames)s.push({name:o,error:t("log.msg.invalidImageContent")}),logWarn(o,t("log.msg.extMismatch"));for(const o of n.entries)r.push({file:new File([o.blob],o.baseName,{type:o.blob.type}),baseName:o.baseName});n=null}else{const o=new Uint8Array(await f.arrayBuffer()),I=await new Promise((l,w)=>fflate.unzip(o,(R,E)=>R?w(R):l(E)));for(const[l,w]of Object.entries(I)){if(l.endsWith("/"))continue;const R=l.split(".").pop()?.toLowerCase();if(!VALID_EXTENSIONS.includes(R))continue;const E=l.split("/").pop();if(!E)continue;if(!isValidImageBytes(w)){s.push({name:E,error:t("log.msg.invalidImageContent")}),logWarn(E,t("log.msg.extMismatch"));continue}const z=MIME_MAP[R]||"application/octet-stream";r.push({file:new File([w],E,{type:z}),baseName:E})}}if(r.length===0)return showTempStatus(t("zip.noImages"),3e3),{added:0,errors:s};batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.addingZip",{n:r.length});const m=new Array(r.length);let d=0,h=0;const v=async function(){for(;;){const o=d++;if(o>=r.length)return;const I=r[o];try{m[o]=await prepareImageData(I.file)}catch(l){s.push({name:I.baseName,error:l.message}),logError(I.baseName,t("log.msg.zipAddFailed",{msg:l.message}))}I.file=null,h++,updateProgressStatus(batchStatusEl,h,r.length,"action.add")}},g=[],a=Math.min(4,r.length);for(let o=0;o<a;o++)g.push(v());await Promise.all(g);const u=m.filter(Boolean);return commitImageBatch(u),showTempStatus(t("zip.added",{n:u.length,extra:s.length?t("zip.addedFailedPart",{n:s.length}):""}),3e3),{added:u.length,errors:s}}catch(n){return showTempStatus(t("zip.extractFailed",{msg:n.message}),3e3),logError(f.name,t("log.msg.zipExtractFailed",{msg:n.message})),{added:0,errors:[{name:f.name,error:n.message}]}}}async function saveImagesAsZip(f){if(typeof fflate>"u"){logError(t("log.category.fflate"),t("log.msg.zipPackUnavailable")),showTempStatus(t("zip.packUnavailable"),3e3);return}const n=guardEmptySelection();if(!n)return;batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.preparingZip",{n:n.length});const r=f.toLowerCase(),s=r==="webp"?await isWebPSupported():!1,m=[];let d=null,h=function(){};const v=new Promise(function(e){h=function(){e()}}),g=new fflate.Zip((e,p)=>{if(e){d=e,h();return}m.push(p)});let a=0,u=0;const o=new Set,I=navigator.hardwareConcurrency||2,l=r==="png"||r==="jpg"||r==="jpeg"||r==="webp",R=Math.min(r==="bmp"?2:4,Math.max(1,Math.floor(I/2)));let E=0;const z=function(e,p){if(l){const c=new fflate.ZipPassThrough(e);return g.add(c),c.push(p,!0),Promise.resolve()}if(p.length>=16e4)return new Promise((c,y)=>{const A=new fflate.AsyncZipDeflate(e,{level:1});g.add(A);const _=A.ondata;A.ondata=function(b,L,O){if(!_){y(new Error(t("log.msg.fflateInternalError")));return}_.call(this,b,L,O),b?y(b):O&&c()},A.push(p,!0)});const S=new fflate.ZipDeflate(e,{level:1});return g.add(S),S.push(p,!0),Promise.resolve()},i=new Set;for(let e=0;e<n.length;e++){for(;i.size>=R&&!d;)await Promise.race([Promise.race(i),v]);if(d)break;E++,(E%5===0||E===n.length)&&updateProgressStatus(batchStatusEl,E,n.length,"action.compress");const p=n[e],S=images.find(c=>c.id===p);if(!S){u++;continue}try{let c=await storage.getCurrent(S.id);if(!c){u++,logError(S.name,t("error.dataMissing"));continue}if(r==="webp"&&!s){u++,logError(S.name,t("error.webpUnsupported"));continue}const y=await convertImageBlob(c,r);c=null;const A=getOutputExtension(r),_=getStatusInfo(S.scrambleLevel).suffix;let b=`${S.name.replace(/\.[^/.]+$/,"").replace(/[\\/:*?"<>|]/g,"_")}_${_}.${A}`;if(o.has(b)){let P=2;const N=b.slice(0,-(A.length+1));for(;o.has(`${N}_${P}.${A}`);)P++;b=`${N}_${P}.${A}`}o.add(b);const L=await y.arrayBuffer(),O=new Uint8Array(L);let x;x=z(b,O).then(function(){a++},function(P){u++,logError(S.name,t("log.msg.zipPackFailed",{msg:P&&P.message||t("error.unknown")}))}).finally(function(){i.delete(x)}),i.add(x)}catch(c){u++,logError(S.name,t("log.msg.zipPackFailed",{msg:c.message||t("error.unknown")}))}}if(d)try{g.terminate()}catch{}else if(await Promise.race([Promise.all(i),v]),d)try{g.terminate()}catch{}if(d){showTempStatus(t("zip.streamError"),3e3);return}if(a===0){showTempStatus(t("zip.noImagesToPack"),3e3);return}batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.finishingZip"),await new Promise(e=>setTimeout(e,10));try{g.end();const e=new Blob(m,{type:"application/zip"});m.length=0;const p=new Date().toISOString().slice(0,19).replace(/:/g,"-");downloadBlob(e,t("zip.fileNamePrefix")+"_"+p+".zip"),showTempStatus(t("zip.packDone",{n:a,extra:u?t("zip.packFailedPart",{n:u}):""}),3e3)}catch(e){showTempStatus(t("zip.createFailed",{msg:e.message}),3e3),logError(t("log.category.zipPack"),t("log.msg.zipCreateFailed",{msg:e.message}))}}
