import React from 'react'
import { create,act,type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach,test,expect,vi } from 'vitest'
const m=vi.hoisted(()=>({id:'a',get:vi.fn(),update:vi.fn(),t:(k:string)=>k}))
vi.mock('react-router-dom',async(importOriginal)=>({...await importOriginal<object>(),useParams:()=>({id:m.id})}))
vi.mock('../../shared/shell/AppContext',()=>({useApp:()=>({role:'vet',pushToast:vi.fn()})}))
vi.mock('../../shared/shell/LocaleContext',()=>({useLocale:()=>({t:m.t,locale:'en'})}))
vi.mock('../../shared/hooks/useLocalizedNavigate',()=>({useLocalizedNavigate:()=>vi.fn()}))
vi.mock('../../shared/ui/PageHeader',()=>({PageHeader:({title}:{title:React.ReactNode})=>React.createElement('header',null,title)}))
vi.mock('../../shared/ui/SpeciesIcon3D',()=>({SpeciesIcon3D:()=>null}))
vi.mock('../../shared/api',async(importOriginal)=>({...await importOriginal<object>(),getPatientStudies:m.get,updatePatient:m.update}))
import Page from './PatientDetailPage'
beforeEach(()=>{m.get.mockReset();m.update.mockReset()})
const data=(id:string)=>({patient:{patient_id:id,name:'patient-'+id,species:'feline'},studies:[]})
test('a delayed patient A response does not overwrite B on navigation',async()=>{
 m.id='a'
 let finish!:(x:ReturnType<typeof data>)=>void
 m.get.mockImplementation((id:string)=>id==='a'?new Promise(r=>finish=r):Promise.resolve(data('b')))
 let tree!:ReactTestRenderer
 function Wrapper(){return React.createElement(Page)}
 await act(async()=>{tree=create(React.createElement(Wrapper))})
 m.id='b'
 await act(async()=>tree.update(React.createElement(Wrapper)))
 expect(JSON.stringify(tree.toJSON())).toContain('patient-b')
 await act(async()=>finish(data('a')))
 expect(JSON.stringify(tree.toJSON())).not.toContain('patient-a')
 expect(JSON.stringify(tree.toJSON())).toContain('patient-b')
 await act(async()=>tree.unmount())
})
test('changing patient discards the previous edit form before B can be saved',async()=>{
 m.id='a'
 m.get.mockImplementation((id:string)=>Promise.resolve(data(id)))
 m.update.mockResolvedValue(data('b').patient)
 let tree!:ReactTestRenderer
 function Wrapper(){return React.createElement(Page)}
 await act(async()=>{tree=create(React.createElement(Wrapper))})
 const edit=tree.root.findAllByType('button').find(b=>b.children.includes('common.edit'))!
 await act(async()=>edit.props.onClick())
 expect(tree.root.findAllByType('input')[0].props.value).toBe('patient-a')
 m.id='b'
 await act(async()=>tree.update(React.createElement(Wrapper)))
 expect(JSON.stringify(tree.toJSON())).toContain('patient-b')
 expect(tree.root.findAllByType('input')).toHaveLength(0)
 expect(m.update).not.toHaveBeenCalled()
 const editB=tree.root.findAllByType('button').find(b=>b.children.includes('common.edit'))!
 await act(async()=>editB.props.onClick())
 expect(tree.root.findAllByType('input')[0].props.value).toBe('patient-b')
 await act(async()=>tree.root.findByType('form').props.onSubmit({preventDefault(){}}))
 expect(m.update).toHaveBeenCalledWith('b',expect.objectContaining({name:'patient-b'}))
 await act(async()=>tree.unmount())
})


test('a pending save from A cannot replace B after navigation',async()=>{
 m.id='a'
 m.get.mockImplementation((id:string)=>Promise.resolve(data(id)))
 let finish!:(patient:ReturnType<typeof data>['patient'])=>void
 m.update.mockImplementation(()=>new Promise(r=>finish=r))
 let tree!:ReactTestRenderer
 function Wrapper(){return React.createElement(Page)}
 await act(async()=>{tree=create(React.createElement(Wrapper))})
 const edit=tree.root.findAllByType('button').find(b=>b.children.includes('common.edit'))!
 await act(async()=>edit.props.onClick())
 await act(async()=>tree.root.findByType('form').props.onSubmit({preventDefault(){}}))
 m.id='b'
 await act(async()=>tree.update(React.createElement(Wrapper)))
 expect(m.get.mock.calls[0][1].signal.aborted).toBe(true)
 await act(async()=>finish({...data('a').patient,name:'saved-a'}))
 expect(JSON.stringify(tree.toJSON())).toContain('patient-b')
 expect(JSON.stringify(tree.toJSON())).not.toContain('saved-a')
 await act(async()=>tree.unmount())
})
