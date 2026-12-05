"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Action, Contact, ContactGroup, DeskState } from "./types";
import { SendReports } from "./send-reports";

async function uploadImage(file:File,mode:"example"|"message",appId?:string) {
  const form=new FormData();form.set("file",file);form.set("mode",mode);if(appId)form.set("appId",appId);
  const response=await fetch("/api/image-upload",{method:"POST",body:form});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Image upload failed.");
  return mode==="example"?data.handle as string:data.id as string;
}

export function Badge({ status, label }: {status:string;label?:string}) {
  const tone = /^(approved|delivered|read|received|opted in)$/i.test(status) ? "mint" : /failed|rejected|error|unknown|opted out/i.test(status) ? "rose" : /pending|submitt|sending|awaiting/i.test(status) ? "amber" : "neutral";
  return <span className={"badge " + tone}>{label ?? status.replaceAll("_"," ").toLowerCase()}</span>;
}

export function MessageStatus({ status }: {status:string}) {
  const labels: Record<string, string> = {
    submitting: "Submitting to Meta",
    accepted: "Accepted by Meta",
    unknown: "Unconfirmed",
  };
  return <Badge status={status} label={labels[status]} />;
}

export function ContactEditor({ contact, groups, run, busy, close }: {contact?:Contact;groups:ContactGroup[];run:Action;busy:boolean;close:()=>void}) {
  const customGroups=groups.filter(group=>!group.systemKey);
  const [consentStatus,setConsentStatus] = useState(contact?.consentStatus ?? 'PENDING');
  const [groupIds,setGroupIds] = useState<string[]>(contact?.groups.filter(group=>!group.systemKey).map(g=>g.id) ?? []);
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); const data = new FormData(e.currentTarget);
    if(await run("contacts",{id:contact?.id,name:data.get("name"),phone:data.get("phone"),consentStatus,groupIds},"Contact saved.")) close();
  }
  return <form className="panel form-card" onSubmit={submit}>
    <div className="card-head"><h2>{contact ? "Edit contact" : "New contact"}</h2><button className="quiet" type="button" onClick={close}>Close</button></div>
    <label>Customer name<input name="name" defaultValue={contact?.name} autoComplete="off" required maxLength={100} /></label>
    <label>WhatsApp number<input name="phone" type="tel" defaultValue={contact?.phone} readOnly={!!contact} placeholder="+91…" required /></label>
    <label>Offers consent<select value={consentStatus} onChange={e=>setConsentStatus(e.target.value as Contact['consentStatus'])}><option value="PENDING">Awaiting response</option><option value="OPTED_IN">Opted in</option><option value="OPTED_OUT">Opted out</option></select><small>Record opted in only when the customer has agreed to offers. Customer replies update this automatically when reply rules and webhooks are configured.</small></label>
    <small>This contact automatically belongs to Opted-in customers, Opted-out customers, or Awaiting response, based on their consent choice.</small>
    {customGroups.length>0&&<fieldset className="group-picker"><legend>Contact groups</legend>{customGroups.map(g=><label className="check" key={g.id}><input type="checkbox" checked={groupIds.includes(g.id)} onChange={e=>setGroupIds(current=>e.target.checked?[...current,g.id]:current.filter(id=>id!==g.id))}/>{g.name}</label>)}</fieldset>}
    <button className="primary" disabled={busy}>Save contact</button>
  </form>;
}

export function GroupManager({groups,run,busy}:{groups:ContactGroup[];run:Action;busy:boolean}) {
  const [name,setName]=useState("");
  const automaticDetails:Record<string,string>={OPTED_IN:'Agreed to offers. Available for offer messages.',OPTED_OUT:'Declined or unsubscribed. Offer messages are blocked.',PENDING:'No consent choice yet. Available for the initial opt-in request.'};
  automaticDetails.WHATSAPP_UNREACHABLE = 'Meta reported the message as undeliverable. A later delivery or incoming message clears this flag.';
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(await run("groups",{name},"Contact group created.")) setName("");
  }
  return <section className="panel group-manager">
    <div className="card-head"><div><h2>Contact groups</h2><small>Contacts can belong to more than one group.</small></div></div>
    <form className="group-create" onSubmit={submit}><label className="sr-only" htmlFor="new-group-name">New group name</label><input id="new-group-name" value={name} onChange={e=>setName(e.target.value)} maxLength={80} placeholder="e.g. Weekend offers" required/><button className="secondary" disabled={busy||!name.trim()}>Create group</button></form>
    {groups.length>0?<ul className="group-list">{groups.map(g=><li key={g.id}><div><strong>{g.name}</strong><small>{g.contactCount??0} contacts</small>{g.systemKey&&<small>{automaticDetails[g.systemKey]||'Updated automatically from consent.'}</small>}</div>{g.systemKey?<span className="badge mint">Automatic</span>:<button className="quiet" type="button" disabled={busy} onClick={()=>{if(window.confirm(`Delete the “${g.name}” group? Contacts will remain in your address book.`))void run("delete-group",{id:g.id},"Contact group deleted.");}}>Delete</button>}</li>)}</ul>:<p className="group-empty">No groups yet. Create one, then assign contacts to it.</p>}
  </section>;
}

export function TemplateEditor({run,busy,close}:{run:Action;busy:boolean;close:()=>void}) {
  const [body,setBody] = useState("");
  const [category,setCategory]=useState("UTILITY"),[image,setImage]=useState<File|null>(null),[uploading,setUploading]=useState(false),[uploadError,setUploadError]=useState("");
  const indices = Array.from(new Set(Array.from(body.matchAll(/\{\{(\d+)\}\}/g),m=>Number(m[1])))).sort((a,b)=>a-b);
  const badIndices = indices.some((n,i)=>n!==i+1);
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); const data = new FormData(e.currentTarget);
    setUploadError("");setUploading(true);
    try {
      const imageHandle=image?await uploadImage(image,"example",String(data.get("appId")||"")):undefined;
      if(await run("templates",{name:data.get("name"),category,language:data.get("language"),body,examples:indices.map(n=>data.get("example"+n)),imageHandle},"Template submitted to Meta.")) close();
    } catch(e) {setUploadError(e instanceof Error?e.message:"Image upload failed.");} finally {setUploading(false);}
  }
  return <form className="panel form-card" onSubmit={submit}>
    <div className="card-head"><h2>New text template</h2><button className="quiet" type="button" onClick={close}>Close</button></div>
    <label>Template name<input name="name" placeholder="order_ready" pattern="[a-z0-9_]+" title="Use lowercase letters, digits and underscores." maxLength={512} required /></label>
    <div className="fields"><label>Category<select name="category" value={category} onChange={e=>{setCategory(e.target.value);setImage(null);}}><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option></select></label>
    <label>Language code<input name="language" defaultValue="en_US" required placeholder="en_US" /></label></div>
    <label>Message body<textarea rows={4} value={body} maxLength={1024} onChange={e=>setBody(e.target.value)} placeholder="Hi {{1}}, your order {{2}} is ready for pickup." required /></label>
    {category==="MARKETING"&&<><label>Example header image (optional)<input type="file" accept="image/jpeg,image/png" onChange={e=>setImage(e.target.files?.[0]||null)}/></label>{image&&<label>Meta App ID<input name="appId" inputMode="numeric" pattern="[0-9]+" required /><small>Find this in your Meta developer app's basic settings.</small></label>}</>}
    {uploadError&&<p role="alert" className="error-text">{uploadError}</p>}
    <small>Add numbered fields such as {"{{1}}"} to personalize each message.</small>
    {badIndices && <p role="alert">Number the fields consecutively from 1.</p>}
    {indices.map(n=><label key={n}>Example for field {n}<input name={"example"+n} required /></label>)}
    <button className="primary" disabled={busy||uploading||badIndices}>{uploading?"Uploading…":"Submit to Meta"}</button>
  </form>;
}

function CampaignPicker({templateId, value, onChange, disabled}: {
  templateId: string; value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  const [campaigns, setCampaigns] = useState<{number: number; createdAt: string}[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function loadCampaigns() {
      try {
        const response = await fetch("/api/desk/campaigns?templateId=" + encodeURIComponent(templateId), {
          cache: "no-store", signal: controller.signal,
        });
        if (response.status === 401 || response.redirected) { window.location.assign("/login"); return; }
        if (!response.ok) throw new Error("Could not load campaigns.");
        const data = await response.json();
        if (!controller.signal.aborted) setCampaigns(data);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void loadCampaigns();
    return () => controller.abort();
  }, [templateId]);
  return <label>Campaign number
    <select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      <option value="auto">Automatic · latest campaign for this template</option>
      <option value="">No campaign</option>
      <option value="new">Create a new campaign</option>
      {campaigns.map(campaign => <option key={campaign.number} value={campaign.number}>
        Campaign #{campaign.number} · {new Date(campaign.createdAt).toLocaleDateString()}
      </option>)}
    </select>
    <small>{error ? "Saved campaigns could not be loaded. Reopen Compose to retry." : "For another batch of the same campaign, select its number to skip phone numbers already attempted."}</small>
  </label>;
}

export function Compose({state,run,busy,sending,go}:{state:DeskState;run:Action;busy:boolean;sending:boolean;go:(view:"Contacts"|"Templates"|"Setup"|"Messages")=>void}) {
  const [purpose,setPurpose]=useState<'STANDARD'|'OPT_IN'>('STANDARD');
  const [recipientType,setRecipientType]=useState<"contact"|"group">("contact"),[contactId,setContact] = useState(""),[groupId,setGroup] = useState(""), [templateId,setTemplate] = useState(""), [parameters,setParams] = useState<string[]>([]);
  const [sent,setSent]=useState(false), [reviewed,setReviewed]=useState(false);
  const [campaign,setCampaign]=useState("auto");
  const [includeExperimentRecipients, setIncludeExperimentRecipients] = useState(false);
  const [retryMarketingLimit, setRetryMarketingLimit] = useState(false);
  const [audience, setAudience] = useState<{reference:string;eligible:number;added:number;deferred:number;campaignSkipped:number;invitationSkipped?:number;marketingRetries?:number;automaticCampaign?:number|"new"} | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [audienceError, setAudienceError] = useState("");
  const [sendReportId, setSendReportId] = useState("");
  const [image,setImage]=useState<File|null>(null),[uploading,setUploading]=useState(false),[uploadError,setUploadError]=useState("");
  const [imagePreview,setImagePreview]=useState("");
  const imageId=useRef("");
  useEffect(()=>{if(!image){setImagePreview("");return;}const url=URL.createObjectURL(image);setImagePreview(url);return()=>URL.revokeObjectURL(url);},[image]);
  const requestId=useRef("");
  const eligible=(c:Contact)=>purpose==='OPT_IN'?c.consentStatus!=='OPTED_OUT':c.consent&&c.consentStatus==='OPTED_IN';
  const contacts=state.contacts.filter(eligible), templates=state.templates.filter(t=>t.supported&&t.status.toUpperCase()==="APPROVED"&&(purpose!=='OPT_IN'||t.id===state.consentSettings?.templateId));
  const contact=contacts.find(c=>c.id===contactId), group=state.groups.find(g=>g.id===groupId), template=templates.find(t=>t.id===templateId);
  const groupMembers=group?state.contacts.filter(c=>c.groups.some(g=>g.id===group.id)):[];
  const eligibleGroupMembers=groupMembers.filter(eligible);
  const values=Array.from({length:template?.parameters??0},(_,i)=>parameters[i]??"");
  const preview=template?.body.replace(/\{\{(\d+)\}\}/g,(match,n)=>values[Number(n)-1]||match);
  const configured=state.setup.hasToken&&!!state.setup.phoneNumberId&&!!state.setup.accountId;
  const canIncludeExperimentRecipients = recipientType === "group" && !!group && purpose === "STANDARD" && template?.category === "MARKETING";
  const useExperimentAudience = canIncludeExperimentRecipients && includeExperimentRecipients;
  const canRetryMarketingLimit = recipientType === "group" && !!group && template?.category === "MARKETING" && !!campaign && campaign !== "new";
  const retryMarketing = canRetryMarketingLimit && retryMarketingLimit;
  const reviewGroupAudience = recipientType === "group" && (useExperimentAudience || !!campaign || (purpose === "OPT_IN" && group?.systemKey === "PENDING"));
  const targetReady=recipientType==="contact"?!!contact:!!group&&(useExperimentAudience||eligibleGroupMembers.length>0);
  const ready=configured && targetReady && !!template && (!template.imageHeader||!!image) && values.every(v=>v.trim());
  const locked = busy || sent || uploading || reviewing;
  function reset() {requestId.current="";imageId.current="";setSent(false);setReviewed(false);setUploadError("");setSendReportId("");setAudience(null);setAudienceError("");}
  async function submit(e:FormEvent) {
    e.preventDefault(); if(!ready||locked) return;
    if(!reviewed) {
      if (!reviewGroupAudience) { setReviewed(true); return; }
      setReviewing(true);
      setAudienceError("");
      try {
        const response = await fetch("/api/desk/preview-send-audience", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ groupId, templateId, purpose, campaign: campaign || undefined, includeExperimentRecipients: useExperimentAudience, retryMarketingLimit: retryMarketing }),
        });
        if (response.status === 401 || response.redirected) {
          window.location.assign("/login");
          return;
        }
        const preview = await response.json();
        if (!response.ok) throw new Error(preview.error || "Could not review the recipient list.");
        setAudience(preview);
        setReviewed(preview.eligible > 0);
      } catch (error) {
        setAudienceError(error instanceof Error ? error.message : "Could not review the recipient list.");
      } finally {
        setReviewing(false);
      }
      return;
    }
    requestId.current ||= crypto.randomUUID();
    setUploading(true);
    try {
      if(template?.imageHeader && image && !imageId.current) imageId.current=await uploadImage(image,"message");
      setSendReportId(requestId.current);
      const result=recipientType==="contact"
        ? await run("send",{contactId,templateId,purpose,parameters:values,requestId:requestId.current,imageId:imageId.current,campaign:campaign||undefined},"Send request recorded. Check Messages for its status.")
        : await run("send-group",{
          groupId,templateId,purpose,parameters:values,batchId:requestId.current,imageId:imageId.current,
          includeExperimentRecipients:useExperimentAudience,retryMarketingLimit:retryMarketing,audienceReference:audience?.reference,campaign:campaign||undefined,
        },"Group send finished.");
      if(result) setSent(true);
      else if (reviewGroupAudience) { setReviewed(false); setAudience(null); }
    } catch(e) {setUploadError(e instanceof Error?e.message:"Image upload failed.");} finally {setUploading(false);}
  }
  return <div className="compose-grid"><form onSubmit={submit} className="panel form-card">
    <div className="card-head"><h2>Message details</h2></div>
    <label>Message purpose<select value={purpose} disabled={locked} onChange={e=>{const next=e.target.value as 'STANDARD'|'OPT_IN';setPurpose(next);reset();setRetryMarketingLimit(false);setCampaign("auto");setIncludeExperimentRecipients(false);setContact('');setGroup('');setTemplate(next==='OPT_IN'?state.consentSettings?.templateId||'':'');setParams([]);setImage(null);}}><option value="STANDARD">Offers / normal template (opted-in contacts)</option><option value="OPT_IN">Initial opt-in request (before offers consent)</option></select></label>
    {purpose==='OPT_IN'&&<div className="hint">This mode uses the initial opt-in template configured in Templates. Awaiting contacts can receive it before opting in; contacts who explicitly opted out are skipped. Use contacts who have agreed to be contacted.</div>}
    {!configured&&<div className="hint">Connect your Meta account to send. <button className="link" type="button" onClick={()=>go("Setup")}>Open setup</button></div>}
    <label>Send to<select value={recipientType} onChange={e=>{reset();setRetryMarketingLimit(false);setIncludeExperimentRecipients(false);setRecipientType(e.target.value as "contact"|"group");setContact("");setGroup("");}} disabled={locked}><option value="contact">One contact</option><option value="group">A contact group</option></select></label>
    {recipientType==="contact"?<>
      <label>Recipient<select value={contactId} onChange={e=>{reset();setContact(e.target.value);}} disabled={locked}><option value="">Choose a contact</option>{contacts.map(c=><option value={c.id} key={c.id}>{c.name} · {c.phone}</option>)}</select></label>
      {!contacts.length&&<small>No eligible contacts for this purpose. <button type="button" className="link" onClick={()=>go("Contacts")}>Contacts →</button></small>}
    </>:<>
      <label>Recipient group<select value={groupId} onChange={e=>{reset();setRetryMarketingLimit(false);setIncludeExperimentRecipients(false);setGroup(e.target.value);}} disabled={locked}><option value="">Choose a group</option>{state.groups.map(g=><option value={g.id} key={g.id}>{g.name} ({g.contactCount??0})</option>)}</select></label>
      {group&&!reviewGroupAudience&&<div className="hint">This group has {groupMembers.length} contacts. {eligibleGroupMembers.length} {purpose==='OPT_IN'?'eligible':'opted-in'} contacts will receive the message; {groupMembers.length-eligibleGroupMembers.length} ineligible contacts will be skipped.</div>}
      {!state.groups.length&&<small>Create a contact group and assign contacts first. <button type="button" className="link" onClick={()=>go("Contacts")}>Open Contacts →</button></small>}
      {group&&!useExperimentAudience&&eligibleGroupMembers.length===0&&<small>This group has no eligible contacts for this message purpose.</small>}
    </>}
    <label>Approved template<select value={templateId} onChange={e=>{reset();setCampaign("auto");setRetryMarketingLimit(false);setIncludeExperimentRecipients(false);setTemplate(e.target.value);setParams([]);}} disabled={locked}><option value="">Choose a template</option>{templates.map(t=><option key={t.id} value={t.id}>{t.name} · {t.language}</option>)}</select></label>
    {template && <CampaignPicker key={template.id} templateId={template.id} value={campaign}
      disabled={locked} onChange={value => { reset(); setRetryMarketingLimit(false); setCampaign(value); }} />}
    {canIncludeExperimentRecipients && <fieldset className="group-picker" disabled={locked}>
      <label className="check"><input type="checkbox" checked={includeExperimentRecipients} onChange={event => {
        reset();
        setIncludeExperimentRecipients(event.target.checked);
      }} />Include eligible recipients who last failed with 130472</label>
      <small>This can add opted-in contacts outside the selected group if they messaged your business in the last 24 hours.</small>
    </fieldset>}
    {template?.imageHeader&&<label>Message image<input type="file" accept="image/jpeg,image/png" disabled={locked} onChange={e=>{reset();setImage(e.target.files?.[0]||null);}} required /><small>Choose a JPEG or PNG image under 5 MB.</small></label>}
    {canRetryMarketingLimit && <fieldset className="group-picker" disabled={locked}>
      <label className="check"><input type="checkbox" checked={retryMarketingLimit} onChange={event => {
        reset();
        setRetryMarketingLimit(event.target.checked);
      }} />Include 131049 marketing delivery limit retries</label>
      <small>Allows one retry per eligible contact in this group and campaign after at least 24 hours.</small>
    </fieldset>}
    {uploadError&&<p role="alert" className="error-text">{uploadError}</p>}
    {audienceError&&<p role="alert" className="error-text">{audienceError}</p>}
    {!templates.length && <small>
      {purpose === 'OPT_IN' ? 'Configure an approved initial template and its reply rules in Templates.' : 'Sync or create an approved template.'}{' '}
      <button type="button" className="link" onClick={() => go('Templates')}>Open Templates →</button>
    </small>}
    {values.map((v,i)=><label key={i}>Field {i+1}<input value={v} disabled={locked} onChange={e=>{reset();setParams(values.map((s,j)=>j===i?e.target.value:s));}} required /></label>)}
    {reviewGroupAudience && audience && !sent && !sending && <div className="hint" role="status">
      <strong>{audience.eligible} eligible recipients</strong>
      {retryMarketing && <div>{audience.marketingRetries ?? 0} eligible 131049 retries included.</div>}
      {!!audience.invitationSkipped && <div>{audience.invitationSkipped} skipped because this opt-in template was already attempted.</div>}
      {audience.automaticCampaign === "new" && <div>A campaign number will be created when you confirm.</div>}
      {typeof audience.automaticCampaign === "number" && <div>Campaign #{audience.automaticCampaign} · {audience.campaignSkipped} previously attempted recipients skipped.</div>}
      {campaign && campaign !== "new" && campaign !== "auto" && <div>Already attempted in campaign #{campaign}: {audience.campaignSkipped}. These contacts will be skipped.</div>}
      {useExperimentAudience && <div>Added outside the group: {audience.added}. Skipped in the group due to a closed 24-hour window: {audience.deferred}.</div>}
    </div>}
    {reviewed&&!reviewGroupAudience&&!sent&&!sending&&<div className="hint">{recipientType==="contact"?<>Send this WhatsApp message to <strong>{contact?.name}</strong> at {contact?.phone}?</>:<>Send this WhatsApp message to <strong>{eligibleGroupMembers.length} {purpose==='OPT_IN'?'eligible':'opted-in'} contacts</strong> in “{group?.name}”?</>}</div>}
    {!sent && <button className="primary" disabled={locked||!ready}>{sending?"Sending…":reviewing?"Checking recipients…":busy||uploading?"Preparing…":reviewed?"Confirm and send":"Review message"}</button>}
    {sendReportId && <SendReports key={sendReportId} sendId={sendReportId} submitting={sending} openMessages={() => go("Messages")} />}
  </form>
  <aside className="panel preview-panel">
    <h2>Message preview</h2>
    <div className="preview-chat">
      <div className="conversation-label"><span className="brand-mark mini">B</span>Mancherikalam BigBazar</div>
      <div className="chat-bubble">
        {template?.imageHeader && imagePreview && <img src={imagePreview} alt="Selected message header" style={{display:"block",maxWidth:"100%",maxHeight:240,marginBottom:10}} />}
        {preview || "Select a template to preview the message here."}
        {template?.footer && <small style={{display:"block",marginTop:10}}>{template.footer}</small>}
      </div>
      {!!template?.buttons.length && <div aria-label="Template buttons" style={{display:"grid",gap:6,marginTop:10}}>
        {template.buttons.map(({ text }, index) => <div className="secondary" style={{textAlign:"center",overflowWrap:"anywhere"}} key={index}>{text}</div>)}
      </div>}
    </div>
    {template && <small>{template.name} · {template.language}</small>}
  </aside></div>;
}

