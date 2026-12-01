const CURVE_CACHE_BUDGET_BYTES=100663296,PIXEL_WORKER_CODE=`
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

            var srcU32 = new Uint32Array(srcBuffer);
            var dstBuffer = new ArrayBuffer(totalPixels * 4);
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
    `;class Semaphore{constructor(e){this.max=e,this.count=0,this.queue=[]}acquire(){return this.count<this.max?(this.count++,Promise.resolve()):new Promise(function(e){this.queue.push(e)}.bind(this))}release(){this.count--;const e=this.queue.shift();e&&(this.count++,e())}}class WorkerPool{constructor(e){this.size=e,this._blobUrl=null,this.workers=[],this.queue=[],this._init()}_init(){this._failed=!1;const e=new Blob([PIXEL_WORKER_CODE],{type:"application/javascript"});this._blobUrl=URL.createObjectURL(e);for(let i=0;i<this.size;i++)try{const a=new Worker(this._blobUrl);this.workers.push({worker:a,busy:!1,curveKey:null})}catch{this._failed=!0,this.terminate();return}}get failed(){return this._failed}process(e){const i=this;return new Promise(function(a,s){let o=null;for(let l=0;l<i.workers.length;l++)if(!i.workers[l].busy){o=i.workers[l];break}o?i._dispatch(o,e,a,s):i.queue.push({task:e,resolve:a,reject:s})})}_dispatch(e,i,a,s){const o=this;e.busy=!0,e.worker.onmessage=function(f){e.busy=!1,a(f.data.dstBuffer),o._processQueue()},e.worker.onerror=function(f){e.worker.terminate(),e.busy=!1;const h=o.workers.indexOf(e);h!==-1&&o.workers.splice(h,1),s(f),o._tryRecreateWorker(),o._processQueue()};const d=!(i.curve.byteLength*this.size<=100663296)||e.curveKey!==i.key,w={srcBuffer:i.srcBuffer,totalPixels:i.totalPixels,encrypt:i.encrypt,key:i.key};d&&(w.curve=i.curve,w.offset=i.offset);try{e.worker.postMessage(w,[i.srcBuffer]),d&&(e.curveKey=i.key)}catch(f){e.worker.terminate(),e.busy=!1;const h=o.workers.indexOf(e);h!==-1&&o.workers.splice(h,1),s(f),o._tryRecreateWorker(),o._processQueue()}}_processQueue(){if(this.queue.length===0)return;if(this.workers.length===0){for(;this.queue.length>0;){const a=this.queue.shift();try{a.reject(new Error(t("log.msg.workerPoolExhausted")))}catch{}}return}let e=null;for(let a=0;a<this.workers.length;a++)if(!this.workers[a].busy){e=this.workers[a];break}if(!e)return;const i=this.queue.shift();this._dispatch(e,i.task,i.resolve,i.reject)}_tryRecreateWorker(){if(!(this._failed||!this._blobUrl))try{const e=new Worker(this._blobUrl);this.workers.push({worker:e,busy:!1,curveKey:null})}catch{}}terminate(){for(let e=0;e<this.workers.length;e++)this.workers[e].worker.terminate();this._blobUrl&&(URL.revokeObjectURL(this._blobUrl),this._blobUrl=null),this.workers=[],this.queue=[]}}let _workerPool=null;function getWorkerPool(){if(!_workerPool){const r=Math.max(1,(navigator.hardwareConcurrency||4)-1);_workerPool=new WorkerPool(r)}return _workerPool}async function restoreImageData(r){const e=await storage.get(`original_${r.id}`);if(!e)throw new Error(t("error.originalMissing"));await storage.set(`current_${r.id}`,e),r.scrambleLevel=0,r.format=(e.type||"image/png").replace("image/","").toUpperCase(),r.processed=!1,r.size=e.size,await updateThumbnail(r.id,e),updateImageInfo(r.id)}async function processSingleImage(r,e){if(e==="restore"){await restoreImageData(r);return}const i=await storage.get(`current_${r.id}`);if(!i)throw new Error(t("error.dataMissing"));const a=await createImageBitmap(i,{premultiplyAlpha:"none"}),s=getCanvasFromPool(a.width,a.height);try{const o=drawBitmapToCanvas(s,a,{willReadFrequently:!0}),l=o.getImageData(0,0,s.width,s.height),d=s.width*s.height,{curve:w,offset:f}=getCachedCurve(s.width,s.height),h=new Uint32Array(l.data.buffer,l.data.byteOffset,d),g=new ImageData(s.width,s.height),p=new Uint32Array(g.data.buffer);permutePixelsByCurve(h,p,w,f,e==="encrypt"),o.putImageData(g,0,0);const n=await canvasToBlobPromise(s,"image/png");await storage.set(`current_${r.id}`,n),r.scrambleLevel=(r.scrambleLevel||0)+(e==="encrypt"?1:-1),r.format="PNG",r.processed=!0,r.size=n.size,await updateThumbnail(r.id,n,s),updateImageInfo(r.id)}finally{a&&a.close(),releaseCanvasToPool(s)}}async function processOneImageConcurrent(r,e,i){if(e==="restore"){await restoreImageData(r);return}const a=await storage.get("current_"+r.id);if(!a)throw new Error(t("error.dataMissing"));const s=await createImageBitmap(a,{premultiplyAlpha:"none"}),o=getCanvasFromPool(s.width,s.height);try{const l=drawBitmapToCanvas(o,s,{willReadFrequently:!0}),d=l.getImageData(0,0,o.width,o.height),w=o.width*o.height,f=d.data.buffer.slice(d.data.byteOffset,d.data.byteOffset+d.data.byteLength),{curve:h,offset:g}=getCachedCurve(o.width,o.height),p=await i.process({srcBuffer:f,curve:h,offset:g,key:o.width+"x"+o.height,encrypt:e==="encrypt",totalPixels:w}),n=new ImageData(new Uint8ClampedArray(p),o.width,o.height);l.putImageData(n,0,0);const c=await canvasToBlobPromise(o,"image/png");await storage.set("current_"+r.id,c),r.scrambleLevel=(r.scrambleLevel||0)+(e==="encrypt"?1:-1),r.format="PNG",r.processed=!0,r.size=c.size,await updateThumbnail(r.id,c,o),updateImageInfo(r.id)}finally{s&&s.close(),releaseCanvasToPool(o)}}async function processBatchConcurrent(r){const e=guardEmptySelection();if(!e)return null;const i=new Set(e),a=new Map(images.map(n=>[n.id,n])),s=[],o=new Set;for(let n=0;n<processOrder.length;n++){const c=processOrder[n];if(c<0||c>=images.length)continue;const u=images[c];!u||!i.has(u.id)||o.has(u.id)||(o.add(u.id),s.push(u))}for(const n of e){if(o.has(n))continue;const c=a.get(n);c&&(s.push(c),o.add(n))}if(s.length===0)return showTempStatus(t("toast.selectFirst")),null;batchStatusEl.innerHTML='<div class="loading"></div> '+t("progress.processing",{n:s.length}),startProcessingTimer(s.length,r);const l=getWorkerPool();if(l.failed){logWarn(t("log.category.worker"),t("log.msg.workerUnavailableSerial"));let n=0,c=0;for(let u=0;u<s.length;u++){const m=s[u],v=getImageItemEl(m.id),b=v?showProcessingOverlay(v):null;try{await processSingleImage(m,r),n++}catch(y){c++,logError(m.name,t("log.msg.processFailedDetail",{msg:y.message||t("error.unknown")}))}finally{b&&b.remove(),await updateProgressStatus(batchStatusEl,u+1,s.length,"action.process")}}return showBatchStatus(n,c,"action.process"),!0}const d=Math.max(1,l.size*2),w=new Semaphore(d);let f=0,h=0,g=0;const p=s.map(function(n){return(async function(){const c=getImageItemEl(n.id),u=c?showProcessingOverlay(c):null;await w.acquire();try{await processOneImageConcurrent(n,r,l),f++}catch(m){h++,logError(n.name,t("log.msg.processFailedDetail",{msg:m.message||t("error.unknown")}))}finally{u&&u.remove(),g++,await updateProgressStatus(batchStatusEl,g,s.length,"action.process"),w.release()}})()});return await Promise.allSettled(p),showBatchStatus(f,h,"action.process"),!0}
