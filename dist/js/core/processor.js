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
    `;class Semaphore{constructor(e){this.max=e,this.count=0,this.queue=[]}acquire(){return this.count<this.max?(this.count++,Promise.resolve()):new Promise(function(e){this.queue.push(e)}.bind(this))}release(){this.count--;const e=this.queue.shift();e&&(this.count++,e())}}class WorkerPool{constructor(e){this.size=e,this._blobUrl=null,this.workers=[],this.queue=[],this._spare=null,this._init()}_takeSpare(e){const r=this._spare;return r&&r.bytes===e?(this._spare=null,r.buffer):null}recycle(e){!e||e.byteLength>268435456||(this._spare={bytes:e.byteLength,buffer:e})}_init(){this._failed=!1;const e=new Blob([PIXEL_WORKER_CODE],{type:"application/javascript"});this._blobUrl=URL.createObjectURL(e);for(let r=0;r<this.size;r++)try{const a=new Worker(this._blobUrl);this.workers.push({worker:a,busy:!1,curveKey:null})}catch{this._failed=!0,this.terminate();return}}get failed(){return this._failed}process(e){const r=this;return new Promise(function(a,s){let o=null;for(let c=0;c<r.workers.length;c++)if(!r.workers[c].busy){o=r.workers[c];break}o?r._dispatch(o,e,a,s):r.queue.push({task:e,resolve:a,reject:s})})}_dispatch(e,r,a,s){const o=this;e.busy=!0,e.worker.onmessage=function(h){e.busy=!1,a(h.data.dstBuffer),o._processQueue()},e.worker.onerror=function(h){e.worker.terminate(),e.busy=!1;const w=o.workers.indexOf(e);w!==-1&&o.workers.splice(w,1),s(h),o._tryRecreateWorker(),o._processQueue()};const f=!(r.curve.byteLength*this.size<=100663296)||e.curveKey!==r.key,d={srcBuffer:r.srcBuffer,totalPixels:r.totalPixels,encrypt:r.encrypt,key:r.key};f&&(d.curve=r.curve,d.offset=r.offset);const g=[r.srcBuffer],p=this._takeSpare(r.totalPixels*4);p&&(d.recycleBuffer=p,g.push(p));try{e.worker.postMessage(d,g),f&&(e.curveKey=r.key)}catch(h){e.worker.terminate(),e.busy=!1;const w=o.workers.indexOf(e);w!==-1&&o.workers.splice(w,1),s(h),o._tryRecreateWorker(),o._processQueue()}}_processQueue(){if(this.queue.length===0)return;if(this.workers.length===0){for(;this.queue.length>0;){const a=this.queue.shift();try{a.reject(new Error(t("log.msg.workerPoolExhausted")))}catch{}}return}let e=null;for(let a=0;a<this.workers.length;a++)if(!this.workers[a].busy){e=this.workers[a];break}if(!e)return;const r=this.queue.shift();this._dispatch(e,r.task,r.resolve,r.reject)}_tryRecreateWorker(){if(!(this._failed||!this._blobUrl))try{const e=new Worker(this._blobUrl);this.workers.push({worker:e,busy:!1,curveKey:null})}catch{}}terminate(){for(let e=0;e<this.workers.length;e++)this.workers[e].worker.terminate();this._blobUrl&&(URL.revokeObjectURL(this._blobUrl),this._blobUrl=null),this.workers=[],this.queue=[],this._spare=null}}let _workerPool=null;function getWorkerPool(){if(!_workerPool){const i=Math.max(1,(navigator.hardwareConcurrency||4)-1);_workerPool=new WorkerPool(i)}return _workerPool}async function restoreImageData(i){const e=await storage.get(`original_${i.id}`);if(!e)throw new Error(t("error.originalMissing"));await storage.set(`current_${i.id}`,e),i.scrambleLevel=0,i.format=(e.type||"image/png").replace("image/","").toUpperCase(),i.processed=!1,i.size=e.size,await updateThumbnail(i.id,e),updateImageInfo(i.id)}async function commitProcessedResult(i,e,r,a){await storage.set(`current_${i.id}`,r),i.scrambleLevel=(i.scrambleLevel||0)+(a==="encrypt"?1:-1),i.format="PNG",i.processed=!0,i.size=r.size,await updateThumbnail(i.id,r,e),updateImageInfo(i.id)}async function processSingleImage(i,e){if(e==="restore"){await restoreImageData(i);return}const r=await storage.get(`current_${i.id}`);if(!r)throw new Error(t("error.dataMissing"));const a=await createImageBitmap(r,{premultiplyAlpha:"none"}),s=getCanvasFromPool(a.width,a.height);try{const o=drawBitmapToCanvas(s,a,{willReadFrequently:!0}),c=o.getImageData(0,0,s.width,s.height),f=s.width*s.height,{curve:d,offset:g}=getCachedCurve(s.width,s.height),p=new Uint32Array(c.data.buffer,c.data.byteOffset,f),h=new ImageData(s.width,s.height),w=new Uint32Array(h.data.buffer);permutePixelsByCurve(p,w,d,g,e==="encrypt"),o.putImageData(h,0,0);const n=await canvasToBlobPromise(s,"image/png");await commitProcessedResult(i,s,n,e)}finally{a&&a.close(),releaseCanvasToPool(s)}}async function processOneImageConcurrent(i,e,r){if(e==="restore"){await restoreImageData(i);return}const a=await storage.get("current_"+i.id);if(!a)throw new Error(t("error.dataMissing"));const s=await createImageBitmap(a,{premultiplyAlpha:"none"}),o=getCanvasFromPool(s.width,s.height);try{const c=drawBitmapToCanvas(o,s,{willReadFrequently:!0}),f=c.getImageData(0,0,o.width,o.height),d=o.width*o.height,g=f.data.buffer,p=f.data.byteOffset===0&&f.data.byteLength===g.byteLength?g:g.slice(f.data.byteOffset,f.data.byteOffset+f.data.byteLength),{curve:h,offset:w}=getCachedCurve(o.width,o.height),n=await r.process({srcBuffer:p,curve:h,offset:w,key:o.width+"x"+o.height,encrypt:e==="encrypt",totalPixels:d}),u=new ImageData(new Uint8ClampedArray(n),o.width,o.height);c.putImageData(u,0,0);const l=await canvasToBlobPromise(o,"image/png");r.recycle(n),await commitProcessedResult(i,o,l,e)}finally{s&&s.close(),releaseCanvasToPool(o)}}async function processBatchConcurrent(i){const e=guardEmptySelection();if(!e)return null;const r=new Set(e),a=new Map(images.map(n=>[n.id,n])),s=[],o=new Set;for(let n=0;n<processOrder.length;n++){const u=processOrder[n];if(u<0||u>=images.length)continue;const l=images[u];!l||!r.has(l.id)||o.has(l.id)||(o.add(l.id),s.push(l))}for(const n of e){if(o.has(n))continue;const u=a.get(n);u&&(s.push(u),o.add(n))}if(s.length===0)return showTempStatus(t("toast.selectFirst")),null;batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.processing",{n:s.length}),startProcessingTimer(s.length,i);const c=getWorkerPool();if(c.failed){logWarn(t("log.category.worker"),t("log.msg.workerUnavailableSerial"));let n=0,u=0;for(let l=0;l<s.length;l++){const y=s[l],m=getImageItemEl(y.id),b=m?showProcessingOverlay(m):null;try{await processSingleImage(y,i),n++}catch(v){u++,logError(y.name,t("log.msg.processFailedDetail",{msg:v.message||t("error.unknown")}))}finally{b&&b.remove(),await updateProgressStatus(batchStatusEl,l+1,s.length,"action.process")}}return showBatchStatus(n,u,"action.process"),!0}const f=Math.max(1,c.size*2),d=new Semaphore(f);let g=0,p=0,h=0;const w=s.map(function(n){return(async function(){const u=getImageItemEl(n.id),l=u?showProcessingOverlay(u):null;await d.acquire();try{await processOneImageConcurrent(n,i,c),g++}catch(y){p++,logError(n.name,t("log.msg.processFailedDetail",{msg:y.message||t("error.unknown")}))}finally{l&&l.remove(),h++,await updateProgressStatus(batchStatusEl,h,s.length,"action.process"),d.release()}})()});return await Promise.allSettled(w),showBatchStatus(g,p,"action.process"),!0}
