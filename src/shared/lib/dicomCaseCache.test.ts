import {test,expect,vi} from 'vitest'
import {cacheCaseDicomFiles,loadCachedCaseDicomFiles} from './dicomCaseCache'
import {effectiveSopOf,setEffectiveSop} from './effectiveSop'
test('cache round-trip preserves the server-assigned effective SOP UID',async()=>{
 // Tiny async IndexedDB boundary stub; the actual production serialization/restoration runs unmodified.
 let persisted:unknown
 const request=(value:unknown)=>{const r:{result:unknown;onsuccess?:()=>void}={result:value};queueMicrotask(()=>r.onsuccess?.());return r}
 const db={close(){},transaction(){const tx:{oncomplete?:()=>void;objectStore():object}={objectStore:()=>({getAll:()=>request([]),put:(row:unknown)=>{persisted=structuredClone(row);queueMicrotask(()=>tx.oncomplete?.())},get:()=>request(persisted)})};return tx}}
 vi.stubGlobal('indexedDB',{open:()=>request(db)})
 try{
  const file=new File(['synthetic'],'slice.dcm',{type:'application/dicom'})
  setEffectiveSop(file,'1.2.3.42')
  await cacheCaseDicomFiles('audit-case',[file])
  const restored=await loadCachedCaseDicomFiles('audit-case')
  expect(restored).toHaveLength(1)
  expect(effectiveSopOf(file)).toBe('1.2.3.42')
  expect(effectiveSopOf(restored![0])).toBe('1.2.3.42')
  expect(await restored![0].text()).toBe('synthetic')
  // Legacy entries lack the optional property. A local upload stays readable.
  const local = new File(['legacy'], 'legacy.dcm')
  await cacheCaseDicomFiles('legacy-case', [local])
  const legacy = await loadCachedCaseDicomFiles('legacy-case')
  expect(effectiveSopOf(legacy![0])).toBeUndefined()
  expect(await legacy![0].text()).toBe('legacy')
 }finally{vi.unstubAllGlobals()}
})
