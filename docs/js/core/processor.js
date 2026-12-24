const CURVE_CACHE_BUDGET_BYTES=100663296,MAX_SPARE_BYTES=268435456,PIXEL_WORKER_CODE=`
        // \u66F2\u7EBF\u6309\u5C3A\u5BF8\u7F13\u5B58\uFF0C\u540C\u4E00\u5C3A\u5BF8\u53EA\u514B\u9686\u4E00\u6B21
        var curve = null;
        var offset = 0;

        self.onmessage = function(e) {
            var data = e.data;
            if (data.curve) {
                curve = data.curve;
                offset = data.offset;
            }

            var srcBuffer = data.srcBuffer;
            var totalPixels = data.totalPixels;
            var encrypt = data.encrypt;
            var needBytes = totalPixels * 4;

            // \u590D\u7528\u4E3B\u7EBF\u7A0B\u4E0A\u4E00\u8F6E\u5F52\u8FD8\u7684\u8F93\u51FA\u7F13\u51B2\uFF1A\u7701\u6389\u6BCF\u6B21 205 MB \u7684\u5206\u914D\u4E0E\u7F3A\u9875
            var recycle = data.recycleBuffer;
            var dstBuffer = (recycle && recycle.byteLength === needBytes) ? recycle : new ArrayBuffer(needBytes);

            var srcU32 = new Uint32Array(srcBuffer);
            var dstU32 = new Uint32Array(dstBuffer);

            // \u6309\u66F2\u7EBF\u5E8F\u63A8\u8FDB\uFF1B\u62C6\u5206\u5FAA\u73AF\u53EA\u4E3A\u53BB\u6389\u6BCF\u8F6E\u7684\u53D6\u6A21\u5206\u652F
            var i;
            if (encrypt) {
                for (i = 0; i < offset; i++) {
                    dstU32[curve[i]] = srcU32[curve[i - offset + totalPixels]];
                }
                for (; i < totalPixels; i++) {
                    dstU32[curve[i]] = srcU32[curve[i - offset]];
                }
            } else {
                var tail = totalPixels - offset;
                for (i = 0; i < tail; i++) {
                    dstU32[curve[i]] = srcU32[curve[i + offset]];
                }
                for (; i < totalPixels; i++) {
                    dstU32[curve[i]] = srcU32[curve[i + offset - totalPixels]];
                }
            }

            // Transferable \u56DE\u4F20 dstBuffer\uFF0C\u96F6\u62F7\u8D1D
            self.postMessage({ dstBuffer: dstBuffer }, [dstBuffer]);
        };
    `;class Semaphore{constructor(e){this.max=e,this.count=0,this.queue=[]}acquire(){return this.count<this.max?(this.count++,Promise.resolve()):new Promise(function(e){this.queue.push(e)}.bind(this))}release(){this.count--;const e=this.queue.shift();e&&(this.count++,e())}}class WorkerPool{constructor(e){this.size=e,this._blobUrl=null,this.workers=[],this.queue=[],this._spare=null,this._init()}_takeSpare(e){const r=this._spare;return r&&r.bytes===e?(this._spare=null,r.buffer):null}recycle(e){!e||e.byteLength>268435456||(this._spare={bytes:e.byteLength,buffer:e})}_init(){this._failed=!1;const e=new Blob([PIXEL_WORKER_CODE],{type:"application/javascript"});this._blobUrl=URL.createObjectURL(e);for(let r=0;r<this.size;r++)try{const s=new Worker(this._blobUrl);this.workers.push({worker:s,busy:!1,curveKey:null})}catch{this._failed=!0,this.terminate();return}}get failed(){return this._failed}process(e){const r=this;return new Promise(function(s,a){let o=null;for(let n=0;n<r.workers.length;n++)if(!r.workers[n].busy){o=r.workers[n];break}o?r._dispatch(o,e,s,a):r.queue.push({task:e,resolve:s,reject:a})})}_dispatch(e,r,s,a){const o=this;e.busy=!0,e.worker.onmessage=function(f){e.busy=!1,s(f.data.dstBuffer),o._processQueue()},e.worker.onerror=function(f){e.worker.terminate(),e.busy=!1;const u=o.workers.indexOf(e);u!==-1&&o.workers.splice(u,1),a(f),o._tryRecreateWorker(),o._processQueue()};const h=!(r.curve.byteLength*this.size<=100663296)||e.curveKey!==r.key,l={srcBuffer:r.srcBuffer,totalPixels:r.totalPixels,encrypt:r.encrypt,key:r.key};h&&(l.curve=r.curve,l.offset=r.offset);const g=[r.srcBuffer],d=this._takeSpare(r.totalPixels*4);d&&(l.recycleBuffer=d,g.push(d));try{e.worker.postMessage(l,g),h&&(e.curveKey=r.key)}catch(f){e.worker.terminate(),e.busy=!1;const u=o.workers.indexOf(e);u!==-1&&o.workers.splice(u,1),a(f),o._tryRecreateWorker(),o._processQueue()}}_processQueue(){if(this.queue.length===0)return;if(this.workers.length===0){for(;this.queue.length>0;){const s=this.queue.shift();try{s.reject(new Error(t("log.msg.workerPoolExhausted")))}catch{}}return}let e=null;for(let s=0;s<this.workers.length;s++)if(!this.workers[s].busy){e=this.workers[s];break}if(!e)return;const r=this.queue.shift();this._dispatch(e,r.task,r.resolve,r.reject)}_tryRecreateWorker(){if(!(this._failed||!this._blobUrl))try{const e=new Worker(this._blobUrl);this.workers.push({worker:e,busy:!1,curveKey:null})}catch{}}terminate(){for(let e=0;e<this.workers.length;e++)this.workers[e].worker.terminate();this._blobUrl&&(URL.revokeObjectURL(this._blobUrl),this._blobUrl=null),this.workers=[],this.queue=[],this._spare=null}}let _workerPool=null;function getWorkerPool(){if(!_workerPool){const i=Math.max(1,(navigator.hardwareConcurrency||4)-1);_workerPool=new WorkerPool(i)}return _workerPool}async function restoreImageData(i){const e=await storage.get(`original_${i.id}`);if(!e)throw new Error(t("error.originalMissing"));await storage.set(`current_${i.id}`,e),i.scrambleLevel=0,i.format=(e.type||"image/png").replace("image/","").toUpperCase(),i.processed=!1,i.size=e.size,await updateThumbnail(i.id,e),updateImageInfo(i.id)}async function commitProcessedResult(i,e,r,s){await storage.set(`current_${i.id}`,r),i.scrambleLevel=(i.scrambleLevel||0)+(s==="encrypt"?1:-1),i.format="PNG",i.processed=!0,i.size=r.size,await updateThumbnail(i.id,r,e),updateImageInfo(i.id)}async function prepareImageForPixelOperation(i){const e=await storage.get(`current_${i.id}`);if(!e)throw new Error(t("error.dataMissing"));const r=await createImageBitmap(e,{premultiplyAlpha:"none"});let s=null,a=!1;try{s=getCanvasFromPool(r.width,r.height);const o=drawBitmapToCanvas(s,r,{willReadFrequently:!0}),n=o.getImageData(0,0,s.width,s.height);return a=!0,{bitmap:r,canvas:s,ctx:o,imgData:n}}finally{a||(s&&releaseCanvasToPool(s),r.close())}}async function processSingleImage(i,e){if(e==="restore"){await restoreImageData(i);return}const{bitmap:r,canvas:s,ctx:a,imgData:o}=await prepareImageForPixelOperation(i);try{const n=s.width*s.height,{curve:h,offset:l}=getCachedCurve(s.width,s.height),g=new Uint32Array(o.data.buffer,o.data.byteOffset,n),d=new ImageData(s.width,s.height),f=new Uint32Array(d.data.buffer);permutePixelsByCurve(g,f,h,l,e==="encrypt"),a.putImageData(d,0,0);const u=await canvasToBlobPromise(s,"image/png");await commitProcessedResult(i,s,u,e)}finally{r&&r.close(),releaseCanvasToPool(s)}}async function processOneImageConcurrent(i,e,r){if(e==="restore"){await restoreImageData(i);return}const{bitmap:s,canvas:a,ctx:o,imgData:n}=await prepareImageForPixelOperation(i);try{const h=a.width*a.height,l=n.data.buffer,g=n.data.byteOffset===0&&n.data.byteLength===l.byteLength?l:l.slice(n.data.byteOffset,n.data.byteOffset+n.data.byteLength),{curve:d,offset:f}=getCachedCurve(a.width,a.height),u=await r.process({srcBuffer:g,curve:d,offset:f,key:a.width+"x"+a.height,encrypt:e==="encrypt",totalPixels:h}),c=new ImageData(new Uint8ClampedArray(u),a.width,a.height);o.putImageData(c,0,0);const w=await canvasToBlobPromise(a,"image/png");r.recycle(u),await commitProcessedResult(i,a,w,e)}finally{s&&s.close(),releaseCanvasToPool(a)}}async function processBatchConcurrent(i){const e=guardEmptySelection();if(!e)return null;const r=new Set(e),s=new Map(images.map(c=>[c.id,c])),a=[],o=new Set;for(let c=0;c<processOrder.length;c++){const w=processOrder[c];if(w<0||w>=images.length)continue;const p=images[w];!p||!r.has(p.id)||o.has(p.id)||(o.add(p.id),a.push(p))}for(const c of e){if(o.has(c))continue;const w=s.get(c);w&&(a.push(w),o.add(c))}if(a.length===0)return showTempStatus(t("toast.selectFirst")),null;batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.processing",{n:a.length}),startProcessingTimer(a.length,i);const n=getWorkerPool(),h=n.failed;h&&logWarn(t("log.category.worker"),t("log.msg.workerUnavailableSerial"));const l=h?null:new Semaphore(Math.max(1,n.size*2));let g=0,d=0,f=0;const u=async function(c){const w=getImageItemEl(c.id),p=w?showProcessingOverlay(w):null;let y=!1;try{l&&(await l.acquire(),y=!0),h?await processSingleImage(c,i):await processOneImageConcurrent(c,i,n),g++}catch(b){d++,logError(c.name,t("log.msg.processFailedDetail",{msg:b.message||t("error.unknown")}))}finally{p&&p.remove(),f++;try{await updateProgressStatus(batchStatusEl,f,a.length,"action.process")}finally{y&&l.release()}}};if(h)for(const c of a)await u(c);else await Promise.allSettled(a.map(u));return showBatchStatus(g,d,"action.process"),!0}
