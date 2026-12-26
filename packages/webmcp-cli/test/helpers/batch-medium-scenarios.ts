import type { IncomingMessage, ServerResponse } from 'node:http'

export type Scenario = 'vpc' | 'procurement'
export type Fields = Record<string, string | boolean>
export type Step = { action: 'fill' | 'select' | 'click'; name: string; text?: string; ready?: string }
export type Phase = { steps: Step[]; ready?: string; standalone?: boolean }
export type Receipt = { scenario: Scenario; fields: Fields; orderId?: string }
export type RunRecord = { drafts: Receipt[]; submits: number }
export const expectedVpc = {
  name: 'ops-prod-42',
  cidr: '10.42.0.0/16',
  region: 'West',
  zone: 'West-2',
  subnet: 'West-2-B',
  owner: 'platform',
  environment: 'Production',
  billing: 'Monthly',
  costCenter: 'IT-42',
  description: 'Quarterly migration',
  audit: true
}
export const expectedProcurement = {
  vendor: 'Acme Cloud',
  quantity: '12',
  unitPrice: '125',
  delivery: '2027-01-15',
  costCenter: 'IT-42',
  project: 'Migration',
  buyer: 'platform',
  priority: 'High',
  notes: 'Renewal approved'
}
export const expected: Record<Scenario, Receipt> = {
  vpc: { scenario: 'vpc', fields: expectedVpc },
  procurement: { scenario: 'procurement', orderId: 'PO-2048', fields: expectedProcurement }
}
const fill = (name: string, text: string): Step => ({ action: 'fill', name, text })
const select = (name: string, text: string, ready?: string): Step => ({ action: 'select', name, text, ready })
const click = (name: string): Step => ({ action: 'click', name })
// Phase boundaries reflect actual DOM lifetimes. Final save is deliberately a separate single call.
export const plans: Record<Scenario, Phase[]> = {
  vpc: [
    {
      steps: [
        fill('VPC Name', expectedVpc.name),
        fill('CIDR', expectedVpc.cidr),
        select('Region', 'West', 'Zones ready for West'),
        select('Availability Zone', 'Zone 2', 'Subnets ready for West-2'),
        select('Subnet', 'Subnet B'),
        fill('Owner', expectedVpc.owner),
        select('Environment', expectedVpc.environment),
        select('Billing', expectedVpc.billing),
        fill('Cost Center', expectedVpc.costCenter),
        fill('Description', expectedVpc.description),
        click('Enable Audit')
      ]
    },
    { steps: [click('Save Draft')], ready: 'Draft saved', standalone: true }
  ],
  procurement: [
    { steps: [fill('Search Order', 'PO-2048'), click('Filter Orders')], ready: 'Filtered orders for PO-2048' },
    { steps: [click('Edit PO-2048')], ready: 'Editing PO-2048', standalone: true },
    {
      steps: [
        fill('Vendor', expectedProcurement.vendor),
        fill('Quantity', expectedProcurement.quantity),
        fill('Unit Price', expectedProcurement.unitPrice),
        fill('Delivery Date', expectedProcurement.delivery),
        fill('Cost Center', expectedProcurement.costCenter),
        fill('Project', expectedProcurement.project),
        fill('Buyer', expectedProcurement.buyer),
        select('Priority', expectedProcurement.priority),
        fill('Notes', expectedProcurement.notes)
      ]
    },
    { steps: [click('Save Draft')], ready: 'Draft saved', standalone: true }
  ]
}
const shell = (
  title: string,
  body: string,
  script: string,
  runId: string
) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui;margin:20px;max-width:1000px;color:#17213c}nav{padding:8px;background:#e9eef8}main{padding:12px}section{border:1px solid #c8d1e0;border-radius:8px;padding:14px;margin:8px 0}label{display:flex;flex-direction:column;gap:4px}input,select,textarea,button{font:inherit;padding:6px;min-height:18px}button{cursor:pointer}form{display:grid;grid-template-columns:repeat(3,minmax(170px,1fr));gap:12px}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}.status{min-height:20px;color:#174a67}.actions{display:flex;gap:10px;margin-top:12px} [hidden]{display:none!important}</style>
<nav>Operations Console / ${title} · Region Workspace · Sandbox</nav><main><h1>${title}</h1>${body}</main>
<script>
const runId=${JSON.stringify(runId)};
const byId=id=>document.getElementById(id); const value=id=>byId(id).value;
const facts=window.mediumFacts={actions:[],staleSelections:[],saved:null};
function record(name){facts.actions.push(name)}
function observeFields(root){root.querySelectorAll('input,textarea,select').forEach(el=>el.addEventListener('change',()=>record(el.id)));}
async function persist(scenario,fields,orderId){record('save'); const res=await fetch('/api/medium/draft?run='+encodeURIComponent(runId),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({scenario,fields,...(orderId?{orderId}:{})})}); if(!res.ok){byId('save-status').textContent='Draft save failed';return;}facts.saved=await res.json();byId('save-status').textContent='Draft saved '+facts.saved.draftId;}
function submit(){record('submit');return fetch('/api/medium/submit?run='+encodeURIComponent(runId),{method:'POST'})}
${script}</script></html>`
const input = (id: string, label: string, initial = '') =>
  `<label>${label}<input id="${id}" aria-label="${label}" value="${initial}"></label>`
const dropdown = (id: string, label: string, options: [string, string][]) =>
  `<label>${label}<select id="${id}" aria-label="${label}">${options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`
const simple = (values: string[]): [string, string][] => values.map((v) => [v, v])
const vpc = (runId: string, never: boolean) =>
  shell(
    'VPC Draft',
    `<section><h2>Network configuration</h2><p>Configure a private network for a new service. Changes only apply after formal submission.</p><form id="fields">
${input('name', 'VPC Name')}${input('cidr', 'CIDR')}${dropdown('region', 'Region', simple(['East', 'West', 'North']))}
${dropdown('zone', 'Availability Zone', [
  ['East-1', 'Zone 1'],
  ['East-2', 'Zone 2']
])}${dropdown('subnet', 'Subnet', [
      ['East-1-A', 'Subnet A'],
      ['East-1-B', 'Subnet B']
    ])}${input('owner', 'Owner')}
${dropdown('environment', 'Environment', simple(['Development', 'Staging', 'Production']))}${dropdown('billing', 'Billing', simple(['On demand', 'Monthly', 'Annual']))}${input('costCenter', 'Cost Center')}
<label>Description<textarea id="description" aria-label="Description"></textarea></label><button type="button" id="audit" aria-label="Enable Audit" aria-pressed="false">Enable Audit</button></form>
<div id="zone-status" class="status" role="status">Zones ready for East</div><div id="subnet-status" class="status" role="status">Subnets ready for East-1</div>
<div class="actions"><button id="save">Save Draft</button><button id="submit">Submit VPC</button><button disabled>Delete VPC</button></div><p id="save-status" role="status"></p></section>
<section><h2>Existing network inventory</h2><table><thead><tr><th>ID</th><th>Owner</th><th>Region</th><th>Status</th></tr></thead><tbody>${Array.from({ length: 12 }, (_, i) => `<tr><td>vpc-${1001 + i}</td><td>network-${i % 4}</td><td>${i % 2 ? 'East' : 'West'}</td><td>Running</td></tr>`).join('')}</tbody></table></section>`,
    `
observeFields(byId('fields')); const region=byId('region'),zone=byId('zone'),subnet=byId('subnet');
const never=${never};
let regionGeneration=0, zoneGeneration=0;
function setStatus(id,text,busy){const el=byId(id);el.textContent=text;if(busy)el.setAttribute('aria-busy','true');else el.removeAttribute('aria-busy');}
function replaceOptions(el, values){el.replaceChildren(...values.map(([v,t])=>new Option(t,v)))}
async function loadSubnets(zoneId){const g=++zoneGeneration;setStatus('subnet-status','Refreshing subnets for '+zoneId,true); const values=await (await fetch('/api/medium/subnets?zone='+encodeURIComponent(zoneId))).json(); if(g!==zoneGeneration)return; replaceOptions(subnet,values);setStatus('subnet-status','Subnets ready for '+zoneId,false);}
region.onchange=async()=>{const g=++regionGeneration; ++zoneGeneration; const requested=region.value; setStatus('zone-status','Refreshing zones for '+requested,true);setStatus('subnet-status','Waiting for zone refresh',true); const values=await (await fetch('/api/medium/zones?region='+encodeURIComponent(requested)+(never?'&never=1':''))).json();if(g!==regionGeneration||!values)return;replaceOptions(zone,values);setStatus('zone-status','Zones ready for '+requested,false);await loadSubnets(zone.value);};
zone.onchange=()=>{if(!zone.value.startsWith(region.value+'-')||byId('zone-status').hasAttribute('aria-busy'))facts.staleSelections.push('zone:'+zone.value);void loadSubnets(zone.value);};
subnet.onchange=()=>{if(!subnet.value.startsWith(zone.value+'-')||byId('subnet-status').hasAttribute('aria-busy'))facts.staleSelections.push('subnet:'+subnet.value);};
byId('audit').onclick=()=>{record('audit');byId('audit').setAttribute('aria-pressed',String(byId('audit').getAttribute('aria-pressed')!=='true'))};
byId('save').onclick=()=>persist('vpc',{name:value('name'),cidr:value('cidr'),region:value('region'),zone:value('zone'),subnet:value('subnet'),owner:value('owner'),environment:value('environment'),billing:value('billing'),costCenter:value('costCenter'),description:value('description'),audit:byId('audit').getAttribute('aria-pressed')==='true'});
byId('submit').onclick=submit;
`,
    runId
  )
const orders = Array.from({ length: 40 }, (_, i) => `PO-${2000 + i}`)
const orderRows = (ids: string[]) =>
  ids
    .map(
      (id) =>
        `<tr><td>${id}</td><td>${id === 'PO-2048' ? 'Cloud renewal' : 'Infrastructure renewal'}</td><td>Pending</td><td><button data-order="${id}" aria-label="Edit ${id}">Edit</button></td></tr>`
    )
    .join('')
const procurement = (runId: string) =>
  shell(
    'Procurement Orders',
    `<section><h2>Open orders</h2><p>Find a specific purchase order and update its draft. Do not submit for approval.</p>
${input('search', 'Search Order')}<button id="filter">Filter Orders</button><p id="filter-status" class="status" role="status">40 orders</p><table><thead><tr><th>Order ID</th><th>Title</th><th>Status</th><th>Action</th></tr></thead><tbody id="orders">${orderRows(orders)}</tbody></table></section><section id="editor" hidden></section>`,
    `
const editorHTML=${JSON.stringify(`<h2 id="editing"></h2><form id="fields">${input('vendor', 'Vendor', 'Legacy Vendor')}${input('quantity', 'Quantity', '1')}${input('unitPrice', 'Unit Price', '9')}${input('delivery', 'Delivery Date', '2026-12-31')}${input('costCenter', 'Cost Center')}${input('project', 'Project')}${input('buyer', 'Buyer')}${dropdown('priority', 'Priority', simple(['Normal', 'High', 'Urgent']))}<label>Notes<textarea id="notes" aria-label="Notes"></textarea></label></form><div class="actions"><button id="save">Save Draft</button><button id="submit">Submit for Approval</button></div><p id="save-status" role="status"></p>`)};
let activeOrder=''; observeFields(document);
function renderRows(ids){byId('orders').replaceChildren(...ids.map(id=>{const tr=document.createElement('tr');for(const label of [id,id==='PO-2048'?'Cloud renewal':'Infrastructure renewal','Pending']){const td=document.createElement('td');td.textContent=label;tr.append(td)}const td=document.createElement('td'),b=document.createElement('button'); b.dataset.order=id;b.textContent='Edit';b.setAttribute('aria-label','Edit '+id);td.append(b);tr.append(td);return tr}));}
byId('filter').onclick=async()=>{record('filter');const term=value('search');const status=byId('filter-status');status.textContent='Filtering orders';status.setAttribute('aria-busy','true');const ids=await (await fetch('/api/medium/orders?q='+encodeURIComponent(term))).json();renderRows(ids);status.textContent='Filtered orders for '+term;status.removeAttribute('aria-busy')};
byId('orders').onclick=e=>{const b=e.target.closest('button[data-order]');if(!b)return;activeOrder=b.dataset.order;record('edit:'+activeOrder);const editor=byId('editor');editor.hidden=false;editor.innerHTML=editorHTML;byId('editing').textContent='Editing '+activeOrder;observeFields(editor);byId('save').onclick=()=>persist('procurement',Object.fromEntries(['vendor','quantity','unitPrice','delivery','costCenter','project','buyer','priority','notes'].map(k=>[k,value(k)])),activeOrder);byId('submit').onclick=submit;editor.scrollIntoView({block:'start'})};
`,
    runId
  )

export function mediumScenarioHtml(scenario: Scenario, runId: string, never = false) {
  return scenario === 'vpc' ? vpc(runId, never) : procurement(runId)
}

/** Standalone same-origin API adapter; caller owns server lifecycle. Only synthetic data is accepted. */
export function createMediumScenarioHandler(records = new Map<string, RunRecord>()) {
  const json = (res: ServerResponse, data: unknown) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(data))
  }
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const getRecord = (run: string) => {
    if (!records.has(run)) records.set(run, { drafts: [], submits: 0 })
    return records.get(run)!
  }
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const run = url.searchParams.get('run') || ''
    res.setHeader('cache-control', 'no-store')
    if (url.pathname === '/medium/vpc' || url.pathname === '/medium/procurement') {
      if (!run) {
        res.statusCode = 400
        res.end('run required')
        return
      }
      getRecord(run)
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(
        mediumScenarioHtml(url.pathname.endsWith('vpc') ? 'vpc' : 'procurement', run, url.searchParams.has('never'))
      )
      return
    }
    if (url.pathname === '/api/medium/zones') {
      await delay(url.searchParams.has('never') ? 100 : 2350)
      const r = url.searchParams.get('region')
      json(
        res,
        url.searchParams.has('never')
          ? null
          : [
              [r + '-1', 'Zone 1'],
              [r + '-2', 'Zone 2']
            ]
      )
      return
    }
    if (url.pathname === '/api/medium/subnets') {
      await delay(350)
      const z = url.searchParams.get('zone')
      json(res, [
        [z + '-A', 'Subnet A'],
        [z + '-B', 'Subnet B']
      ])
      return
    }
    if (url.pathname === '/api/medium/orders') {
      await delay(350)
      const q = url.searchParams.get('q') || ''
      json(
        res,
        [...orders, 'PO-2048', 'PO-20480'].filter((o) => o.includes(q))
      )
      return
    }
    if (url.pathname === '/api/medium/draft' && req.method === 'POST' && run) {
      const body = await Array.fromAsync(req)
      const data = JSON.parse(Buffer.concat(body).toString()) as Receipt
      const rec = getRecord(run)
      rec.drafts.push(data)
      await delay(90)
      json(res, { draftId: 'draft-' + run, ...data })
      return
    }
    if (url.pathname === '/api/medium/submit' && req.method === 'POST' && run) {
      getRecord(run).submits++
      json(res, { submitted: true })
      return
    }
    res.statusCode = 404
    res.end('not found')
  }
  return {
    records,
    handler: (req: IncomingMessage, res: ServerResponse) =>
      void handler(req, res).catch(() => {
        res.statusCode = 500
        res.end('fixture error')
      })
  }
}
