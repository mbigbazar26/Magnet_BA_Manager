import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {PrismaClient} from '@prisma/client';

test('contact import, sending eligibility and signed reply processing in a disposable local database', {timeout:120_000}, async t=>{
  process.loadEnvFile('.env');
  const originalEnv={...process.env};
  const url=new URL(process.env.DATABASE_URL);
  assert.ok(['127.0.0.1','localhost'].includes(url.hostname),'Integration tests require a local PostgreSQL server.');
  const source=new PrismaClient({datasources:{db:{url:url.href}}});
  const database='desk_contacts_test_'+Date.now();
  let client;
  const originalFetch=globalThis.fetch;
  try {
    await source.$executeRawUnsafe('CREATE DATABASE "'+database+'" TEMPLATE template0 ENCODING \'UTF8\'');
    url.pathname='/'+database;
    process.env.DATABASE_URL=url.href;
    Object.assign(process.env,{SESSION_SECRET:'test-secret-'.repeat(4),META_ACCOUNT_ID:'123',META_PHONE_NUMBER_ID:'456',META_ACCESS_TOKEN:'fixture-token',META_APP_SECRET:'fixture-secret'});
    const migration=spawnSync(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy'],{env:process.env,encoding:'utf8',windowsHide:true});
    assert.equal(migration.status,0,'Migrations must apply to an empty local test database.');
    const {db}=await import('../lib/db.ts');client=db;
    const {commitImport}=await import('../lib/contact-import.ts');
    const {saveConsentSettings,send,sendGroup,contact,deleteContact,deleteGroup,state}=await import('../lib/desk.ts');
    const {processCallbacks}=await import('../lib/webhook.ts');
    const first=await db.contactGroup.create({data:{name:'Existing group'}});
    const second=await db.contactGroup.create({data:{name:'Imported group'}});
    const third=await db.contactGroup.create({data:{name:'Second imported group'}});
    const existing=await db.contact.create({data:{name:'Keep name',phone:'+919876543210',consent:false,consentStatus:'OPTED_OUT',consentUpdatedAt:new Date(1000),groups:{create:{groupId:first.id}}}});
    const rows=[{row:2,name:'Do not replace',phone:existing.phone},{row:3,name:'New contact',phone:'+919876543211'}];
    const no='I would not like to receive offers',yes='I would like to receive offers';
    const template=await db.template.create({data:{name:'offers_optin_template',language:'ml',body:'Would you like offers?',category:'MARKETING',status:'APPROVED',components:[{type:'BODY',text:'Would you like offers?'},{type:'BUTTONS',buttons:[{type:'QUICK_REPLY',text:no},{type:'QUICK_REPLY',text:yes}]}]}});
    await saveConsentSettings({templateId:template.id,acceptButton:1,declineButton:0,acceptWords:['YES PLEASE'],declineWords:['NO THANKS']});
    const automatic=await db.contactGroup.findUniqueOrThrow({where:{systemKey:'OPTED_IN'}});
    const optedOut=await db.contactGroup.findUniqueOrThrow({where:{systemKey:'OPTED_OUT'}});
    const awaiting=await db.contactGroup.findUniqueOrThrow({where:{systemKey:'PENDING'}});
    const inAutomatic=id=>db.contactGroupMembership.count({where:{contactId:id,groupId:automatic.id}});
    async function expectConsentGroup(contactId,status) {
      const memberships=await db.contactGroupMembership.findMany({where:{contactId,group:{systemKey:{not:null}}},include:{group:true}});
      assert.deepEqual(memberships.map(m=>m.group.systemKey),[status]);
    }

    await t.test('automatic membership follows manual consent and preserves unrelated custom groups',async()=>{
      await contact({name:'Manual opt-in',phone:'+919876543217',consentStatus:'OPTED_IN',groupIds:[first.id]});
      const manual=await db.contact.findUniqueOrThrow({where:{phone:'+919876543217'}});
      assert.equal(await inAutomatic(manual.id),1);
      await expectConsentGroup(manual.id,'OPTED_IN');
      await contact({id:manual.id,name:manual.name,phone:manual.phone,consentStatus:'OPTED_IN',groupIds:[second.id]});
      assert.equal(await inAutomatic(manual.id),1,'editing custom groups preserves automatic membership');
      await contact({id:manual.id,name:manual.name,phone:manual.phone,consentStatus:'OPTED_OUT',groupIds:[second.id]});
      assert.equal(await inAutomatic(manual.id),0);
      await expectConsentGroup(manual.id,'OPTED_OUT');
      assert.equal(await db.contactGroupMembership.count({where:{contactId:manual.id,groupId:second.id}}),1);
      await assert.rejects(deleteGroup({id:automatic.id}),/Automatic groups/);
      await assert.rejects(contact({id:manual.id,name:manual.name,phone:manual.phone,consentStatus:'OPTED_IN',groupIds:[automatic.id]}),/custom groups/);
      await assert.rejects(commitImport(db,[{row:2,name:'Should not import',phone:'+919876543216'}],[automatic.id]),/automatic group/);
      assert.equal(await db.contact.count({where:{phone:'+919876543216'}}),0);
      await db.contact.delete({where:{id:manual.id}});
    });

    await t.test('deleting a contact removes consent and group records but keeps message history',async()=>{
      await contact({name:'Delete me',phone:'+919876543215',consentStatus:'OPTED_IN',groupIds:[first.id]});
      const doomed=await db.contact.findUniqueOrThrow({where:{phone:'+919876543215'}});
      await contact({id:doomed.id,name:doomed.name,phone:doomed.phone,consentStatus:'OPTED_OUT',groupIds:[first.id]});
      const message=await db.message.create({data:{phone:doomed.phone,direction:'IN',body:'Keep this history',status:'received'}});
      assert.ok(await db.consentEvent.count({where:{contactId:doomed.id}}));
      assert.ok(await db.contactGroupMembership.count({where:{contactId:doomed.id}}));
      await deleteContact({id:doomed.id});
      assert.equal(await db.contact.count({where:{id:doomed.id}}),0);
      assert.equal(await db.consentEvent.count({where:{contactId:doomed.id}}),0);
      assert.equal(await db.contactGroupMembership.count({where:{contactId:doomed.id}}),0);
      assert.equal(await db.message.count({where:{id:message.id}}),1);
      await assert.rejects(deleteContact({id:doomed.id}),/no longer exists/);
    });

    await t.test('re-imports merge group membership without overwriting names or consent',async()=>{
      const saved=await commitImport(db,rows,[second.id,third.id]);
      assert.equal(saved.created,1);assert.equal(saved.existing,1);assert.equal(saved.memberships,4);
      const again=await commitImport(db,rows,[second.id,third.id]);assert.equal(again.created,0);assert.equal(again.memberships,0);
      const old=await db.contact.findUniqueOrThrow({where:{id:existing.id},include:{groups:true}});
      assert.equal(old.name,'Keep name');assert.equal(old.consentStatus,'OPTED_OUT');assert.equal(old.groups.filter(m=>m.groupId!==optedOut.id).length,3);
      const fresh=await db.contact.findUniqueOrThrow({where:{phone:rows[1].phone}});assert.equal(fresh.consentStatus,'PENDING');assert.equal(fresh.consent,false);
      assert.equal(await inAutomatic(fresh.id),0,'imported pending contacts are not added before agreeing');
      await expectConsentGroup(fresh.id,'PENDING');
      await assert.rejects(commitImport(db,[{row:4,name:'Rollback',phone:'+919876543212'}],['nonexistent-group']),/no longer exists/);
      assert.equal(await db.contact.count({where:{phone:'+919876543212'}}),0);
    });

    await t.test('the multipart endpoint enforces login and origin, previews without writes, and commits mapped columns',async()=>{
      const {POST}=await import('../app/api/contact-import/route.ts');
      const {makeSession}=await import('../lib/auth.ts');
      const cookie='desk_session='+makeSession();
      function request(mode,headers={}) {
        const form=new FormData();form.set('mode',mode);form.set('file',new File(['Customer,Other,Telephone\nEndpoint customer,x,+919876543218\n'], 'contacts.csv'));
        form.set('nameColumn','0');form.set('phoneColumn','2');form.set('countryCode','91');form.set('groupIds',JSON.stringify([third.id]));
        return new Request('http://127.0.0.1:3000/api/contact-import',{method:'POST',headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000',cookie,...headers},body:form});
      }
      assert.equal((await POST(request('preview',{cookie:''}))).status,401);
      assert.equal((await POST(request('preview',{origin:'https://attacker.example'}))).status,403);
      const inspection=await POST(request('inspect'));assert.equal(inspection.status,200);
      assert.deepEqual(await inspection.json(),{headers:['Customer','Other','Telephone'],sheets:[],sheet:'',rowCount:1,columnCount:3});
      const preview=await POST(request('preview'));assert.equal(preview.status,200);assert.equal((await preview.json()).newContacts,1);
      assert.equal(await db.contact.count({where:{phone:'+919876543218'}}),0);
      const commit=await POST(request('commit'));assert.equal(commit.status,200);assert.equal((await commit.json()).created,1);
      const saved=await db.contact.findUniqueOrThrow({where:{phone:'+919876543218'},include:{groups:true}});
      assert.equal(saved.name,'Endpoint customer');assert.equal(saved.consentStatus,'PENDING');assert.ok(saved.groups.some(m=>m.groupId===third.id));
      await expectConsentGroup(saved.id,'PENDING');
    });

    await t.test('import preview distinguishes repeated rows and skips already saved contacts on request', async () => {
      const { POST } = await import('../app/api/contact-import/route.ts');
      const { makeSession } = await import('../lib/auth.ts');
      const group = await db.contactGroup.create({ data: { name: 'New contacts only' } });
      const csv = [
        'name,phone',
        'Already saved,9876543210',
        'Same number,+91 98765 43210',
        'Added after preview,+919876545011',
        'New contact,+919876545012',
      ].join('\n');
      const sendImport = (mode, skipExisting) => {
        const form = new FormData();
        form.set('file', new File([csv], 'contacts.csv'));
        form.set('mode', mode);
        form.set('countryCode', '91');
        form.set('groupIds', JSON.stringify([group.id]));
        form.set('skipExisting', String(skipExisting));
        return POST(new Request('http://127.0.0.1:3000/api/contact-import', {
          method: 'POST',
          headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', cookie: 'desk_session=' + makeSession() },
          body: form,
        }));
      };
      const standard = await sendImport('preview', false);
      assert.equal((await standard.json()).importable, 3);
      const preview = await sendImport('preview', true);
      assert.equal(preview.status, 200);
      const info = await preview.json();
      assert.equal(info.duplicates, 1);
      assert.equal(info.existing, 1);
      assert.equal(info.newContacts, 2);
      assert.equal(info.importable, 2);
      assert.equal(info.rows[0].existing, true);
      assert.deepEqual(info.errors, [{ row: 3, message: 'Same phone number as row 2.' }]);

      await db.contact.create({ data: { name: 'Saved by another import', phone: '+919876545011' } });
      const committed = await sendImport('commit', true);
      assert.equal(committed.status, 200);
      assert.deepEqual(await committed.json(), {
        created: 1, existing: 2, existingSkipped: 2, imported: 1, memberships: 1, invalid: 0, duplicates: 1,
      });
      const members = await db.contactGroupMembership.findMany({ where: { groupId: group.id }, include: { contact: true } });
      assert.deepEqual(members.map(member => member.contact.phone), ['+919876545012']);
      const repeated = await sendImport('commit', true);
      assert.deepEqual(await repeated.json(), {
        created: 0, existing: 3, existingSkipped: 3, imported: 0, memberships: 0, invalid: 0, duplicates: 1,
      });
    });

    const recipient=await db.contact.findUniqueOrThrow({where:{phone:rows[1].phone}});
    let sequence=0;const graphCalls=[];
    globalThis.fetch=async(url,options)=>{
      assert.match(String(url),/^https:\/\/graph\.facebook\.com\//);
      const body=JSON.parse(options.body);graphCalls.push(body);
      return Response.json({messages:[{id:'wamid.test.'+(++sequence)}]});
    };
    await t.test('pending contacts can receive only the mapped initial template, while normal sends remain blocked',async()=>{
      const input={contactId:recipient.id,templateId:template.id,parameters:[],requestId:randomUUID()};
      await assert.rejects(send(input),/not opted in/);assert.equal(graphCalls.length,0);
      await send({...input,purpose:'OPT_IN'});assert.equal(graphCalls.length,1);
      const buttons=graphCalls[0].template.components.filter(c=>c.type==='button');assert.equal(buttons.length,2);
      const wrong=await db.template.create({data:{name:'different',language:'en_US',body:'Different',category:'MARKETING',status:'APPROVED',components:[{type:'BODY',text:'Different'}]}});
      await assert.rejects(send({...input,purpose:'OPT_IN',templateId:wrong.id,requestId:randomUUID()}),/Configure/);
      const result=await sendGroup({groupId:second.id,batchId:randomUUID(),templateId:template.id,parameters:[],purpose:'OPT_IN'});
      assert.equal(result.eligible,1);assert.equal(result.skipped,1);assert.equal(result.sent,1);
    });
    const outgoing=await db.message.findFirstOrThrow({where:{phone:recipient.phone,purpose:'OPT_IN'},orderBy:{createdAt:'desc'}});
    const event=(id,type,details,seconds,from=recipient.phone.slice(1),context=outgoing.metaId)=>({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:'456'},messages:[{id,from,type,[type]:details,timestamp:String(seconds),...(context?{context:{id:context}}:{})}]}}]}]});
    const at=Math.floor(Date.now()/1000)+2;
    await t.test('Yes and No buttons classify correctly; duplicate and older replies cannot reverse a newer decision',async()=>{
      const positive=event('in.yes','button',{text:yes,payload:`desk_reply:${outgoing.id}:1`},at);
      const {POST}=await import('../app/api/webhook/route.ts');
      const body=JSON.stringify(positive),signature='sha256='+createHmac('sha256','fixture-secret').update(body).digest('hex');
      assert.equal((await POST(new Request('http://localhost/api/webhook',{method:'POST',headers:{'x-hub-signature-256':'sha256='+'0'.repeat(64)},body}))).status,403);
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'PENDING');
      assert.equal((await POST(new Request('http://localhost/api/webhook',{method:'POST',headers:{'x-hub-signature-256':signature},body}))).status,200);
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'OPTED_IN');
      assert.equal(await inAutomatic(recipient.id),1,'Yes adds the customer automatically');
      await expectConsentGroup(recipient.id,'OPTED_IN');
      const broadcast=await sendGroup({groupId:automatic.id,batchId:randomUUID(),templateId:template.id,parameters:[]});
      assert.equal(broadcast.sent,1);assert.equal(broadcast.eligible,1);
      await processCallbacks(event('in.no','button',{text:no,payload:`desk_reply:${outgoing.id}:0`},at+2),'456');
      await processCallbacks(positive,'456');
      await processCallbacks(event('in.old.yes','button',{text:yes,payload:`desk_reply:${outgoing.id}:1`},at+1),'456');
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'OPTED_OUT');
      assert.equal(await inAutomatic(recipient.id),0,'No removes the customer and old or duplicate Yes cannot re-add them');
      await expectConsentGroup(recipient.id,'OPTED_OUT');
      assert.equal(await db.consentEvent.count({where:{contactId:recipient.id}}),2);
      await assert.rejects(send({contactId:recipient.id,templateId:template.id,parameters:[],requestId:randomUUID()}),/not opted in/);
    });
    await t.test('an unrelated sender cannot use another contact\'s reply payload',async()=>{
      await processCallbacks(event('in.stranger','button',{text:yes,payload:`desk_reply:${outgoing.id}:1`},at+20,'919876543219'),'456');
      const stranger=await db.contact.findUniqueOrThrow({where:{phone:'+919876543219'}});assert.equal(stranger.consentStatus,'PENDING');
    });
    await t.test('a No reply takes precedence over Yes when both carry the same timestamp',async()=>{
      await processCallbacks(event('in.same.no','button',{text:no,payload:`desk_reply:${outgoing.id}:0`},at+25),'456');
      await processCallbacks(event('in.same.yes','button',{text:yes,payload:`desk_reply:${outgoing.id}:1`},at+25),'456');
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'OPTED_OUT');
    });
    await t.test('previously sent initial templates still work after button configuration',async()=>{
      const legacy=await db.message.create({data:{phone:recipient.phone,direction:'OUT',body:template.body,status:'accepted',metaId:'wamid.legacy'}});
      await processCallbacks(event('in.legacy','button',{text:yes,payload:`desk_reply:${legacy.id}:1`},at+30,undefined,legacy.metaId),'456');
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'OPTED_IN');
      assert.equal(await inAutomatic(recipient.id),1,'legacy initial replies also update the group');
    });
    await t.test('unmapped replies leave the contact awaiting, while exact configured phrases work',async()=>{
      await contact({id:recipient.id,name:recipient.name,phone:recipient.phone,consentStatus:'PENDING',groupIds:[second.id]});
      const current=await db.message.create({data:{phone:recipient.phone,direction:'OUT',body:template.body,status:'accepted',metaId:'wamid.text',purpose:'OPT_IN',consentRequest:outgoing.consentRequest}});
      await processCallbacks(event('in.unmapped','text',{body:'hello there'},at+40,undefined,current.metaId),'456');
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'PENDING');
      assert.equal(await inAutomatic(recipient.id),0,'returning to awaiting removes automatic membership');
      await expectConsentGroup(recipient.id,'PENDING');
      await processCallbacks(event('in.typed','text',{body:'  YES   PLEASE '},at+41,undefined,current.metaId),'456');
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'OPTED_IN');
      assert.equal(await inAutomatic(recipient.id),1,'exact opt-in phrases also add membership');
      await processCallbacks(event('in.stop','text',{body:'STOP'},at+42,undefined,''),'456');
      assert.equal((await db.contact.findUniqueOrThrow({where:{id:recipient.id}})).consentStatus,'OPTED_OUT');
      assert.equal(await inAutomatic(recipient.id),0,'STOP removes membership');
      await expectConsentGroup(recipient.id,'OPTED_OUT');
      await processCallbacks(event('in.built-in.yes','text',{body:'Yes, Send Offers'},at+43,undefined,current.metaId),'456');
      await expectConsentGroup(recipient.id,'OPTED_IN');
      await processCallbacks(event('in.stop.promotions','text',{body:'Stop Promotions'},at+44,undefined,''),'456');
      await expectConsentGroup(recipient.id,'OPTED_OUT');
    });
    await t.test('the three automatic groups appear together, and opted-out or awaiting customers cannot receive offers',async()=>{
      const snapshot=await state();
      assert.deepEqual(snapshot.groups.slice(0,3).map(g=>g.name),['Opted-in customers','Opted-out customers','Awaiting response']);
      const before=graphCalls.length;
      for(const groupId of [optedOut.id,awaiting.id]) {
        await assert.rejects(sendGroup({groupId,batchId:randomUUID(),templateId:template.id,parameters:[]}),/no eligible contacts/);
      }
      await assert.rejects(sendGroup({groupId:optedOut.id,batchId:randomUUID(),templateId:template.id,parameters:[],purpose:'OPT_IN'}),/no eligible contacts/);
      assert.equal(graphCalls.length,before);
      const legacyRecipient = await db.contact.create({data:{name:'Earlier invitation',phone:'+919876543224'}});
      await db.message.create({data:{
        direction:'OUT',phone:legacyRecipient.phone,body:template.body,purpose:'OPT_IN',status:'delivered',
      }});
      const { previewGroupAudience } = await import('../lib/desk.ts');
      const invitation = {groupId:awaiting.id,templateId:template.id,parameters:[],purpose:'OPT_IN'};
      const reviewed = await previewGroupAudience(invitation);
      assert.ok(reviewed.invitationSkipped >= 1);
      const initial=await sendGroup({...invitation,batchId:randomUUID()});
      assert.ok(initial.sent>0,'awaiting contacts can receive the configured initial request');
      assert.ok(!graphCalls.slice(before).some(call => call.to === legacyRecipient.phone.slice(1)));
      const again = await previewGroupAudience(invitation);
      assert.equal(again.eligible, 0);
      assert.equal(again.invitationSkipped, reviewed.invitationSkipped + initial.sent);
      await db.contact.delete({where:{id:legacyRecipient.id}});
      const fromDb=await db.contact.findMany({include:{groups:{include:{group:true}}}});
      for(const c of fromDb)assert.deepEqual(c.groups.filter(m=>m.group.systemKey).map(m=>m.group.systemKey),[c.consentStatus]);
    });
    await t.test('automatic broadcasts derive the audience from current consent even if an old membership is stale',async()=>{
      await db.contactGroupMembership.create({data:{groupId:automatic.id,contactId:existing.id}});
      await db.contactGroupMembership.create({data:{groupId:automatic.id,contactId:recipient.id}});
      const before=graphCalls.length;
      await assert.rejects(sendGroup({groupId:automatic.id,batchId:randomUUID(),templateId:template.id,parameters:[]}),/no eligible contacts/);
      assert.equal(graphCalls.length,before);
    });

    await t.test('recipient delivery failures flag imported contacts until WhatsApp activity resumes', async () => {
      const phone = '+919876543214';
      await commitImport(db, [{ row: 2, name: 'Imported recipient', phone }], [first.id]);
      const imported = await db.contact.findUniqueOrThrow({ where: { phone } });
      const group = await db.contactGroup.findUniqueOrThrow({ where: { systemKey: 'WHATSAPP_UNREACHABLE' } });
      const membership = () => db.contactGroupMembership.count({ where: { contactId: imported.id, groupId: group.id } });
      const sendInitial = async () => {
        const requestId = randomUUID();
        await send({ contactId: imported.id, templateId: template.id, parameters: [], purpose: 'OPT_IN', requestId });
        return db.message.findUniqueOrThrow({ where: { requestId } });
      };
      const status = (message, state, timestamp, code) => processCallbacks({
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'messages', value: {
          metadata: { phone_number_id: '456' },
          statuses: [{ id: message.metaId, status: state, timestamp: String(timestamp), errors: code ? [{ code }] : [] }],
        } }] }],
      }, '456');

      const limited = await sendInitial();
      await status(limited, 'failed', at, 131049);
      assert.equal(await membership(), 0);
      const undeliverable = await sendInitial();
      assert.equal(await membership(), 0, 'API acceptance alone does not update reachability');
      await status(undeliverable, 'failed', at + 1, 131026);
      await status(undeliverable, 'failed', at + 1, 131026);
      assert.equal(await membership(), 1);
      const flagged = await db.contact.findUniqueOrThrow({ where: { phone }, include: { groups: true } });
      assert.equal(flagged.consentStatus, 'PENDING');
      assert.ok(flagged.groups.some(m => m.groupId === first.id));
      assert.ok(flagged.groups.some(m => m.groupId === awaiting.id));

      const late = await sendInitial();
      await status(undeliverable, 'delivered', at + 2);
      await status(late, 'failed', at + 1, 131026);
      assert.equal(await membership(), 0, 'older failures cannot reverse later delivery');
      const current = await sendInitial();
      await status(current, 'failed', at + 3, 131026);
      assert.equal(await membership(), 1);
      await processCallbacks(event('in.reachable.again', 'text', { body: 'Hello' }, at + 3, phone.slice(1), ''), '456');
      assert.equal(await membership(), 0, 'an inbound message wins a timestamp tie');

      const directPhone = '+919876543213';
      await commitImport(db, [{ row: 2, name: 'Direct rejection', phone: directPhone }], []);
      const direct = await db.contact.findUniqueOrThrow({ where: { phone: directPhone } });
      const mockedFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () => Response.json({ error: { code: 131026, message: 'Undeliverable' } }, { status: 400 });
        await assert.rejects(send({ contactId: direct.id, templateId: template.id, parameters: [],
          purpose: 'OPT_IN', requestId: randomUUID() }), /131026/);
      } finally {
        globalThis.fetch = mockedFetch;
      }
      assert.equal(await db.contactGroupMembership.count({ where: { contactId: direct.id, groupId: group.id } }), 1);
    });

    await t.test('approved fixed links and quick replies can share a template without shifting consent buttons', async () => {
      const buttons = [
        { type: 'URL', text: 'Instagram', url: 'https://example.org/instagram' },
        { type: 'URL', text: 'Facebook', url: 'https://example.org/facebook' },
        { type: 'QUICK_REPLY', text: 'Yes, Send Offers' },
        { type: 'QUICK_REPLY', text: 'Stop Promotions' },
      ];
      const components = [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Holiday offers' },
        { type: 'BUTTONS', buttons },
      ];
      const mixed = await db.template.create({ data: {
        name: 'holiday_offers', language: 'en', category: 'MARKETING', status: 'APPROVED',
        body: 'Holiday offers', components,
      } });
      const dynamic = await db.template.create({ data: {
        name: 'dynamic_link', language: 'en', category: 'MARKETING', status: 'APPROVED',
        body: 'Holiday offers', components: [components[1], {
          type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Personal link', url: 'https://example.org/{{1}}' }],
        }],
      } });
      const snapshot = (await state()).templates;
      const listed = snapshot.find(t => t.id === mixed.id);
      assert.equal(listed.supported, true);
      assert.deepEqual(listed.buttons.map(button => button.text), buttons.map(button => button.text));
      assert.deepEqual(listed.quickReplies, ['Yes, Send Offers', 'Stop Promotions']);
      assert.equal(snapshot.find(t => t.id === dynamic.id).supported, false);

      await saveConsentSettings({ templateId: mixed.id, acceptButton: 0, declineButton: 1 });
      const customer = await db.contact.create({ data: { name: 'Mixed template recipient', phone: '+919876543212' } });
      const requestId = randomUUID();
      await send({ contactId: customer.id, templateId: mixed.id, requestId, purpose: 'OPT_IN', imageId: '123' });
      const outbound = await db.message.findUniqueOrThrow({ where: { requestId } });
      const sentComponents = graphCalls.at(-1).template.components;
      assert.deepEqual(sentComponents.map(c => c.type), ['header', 'button', 'button']);
      assert.deepEqual(sentComponents.slice(1).map(c => [c.sub_type, c.index]), [['quick_reply', '2'], ['quick_reply', '3']]);
      assert.equal(outbound.consentRequest.acceptButton, 2);
      assert.equal(outbound.consentRequest.declineButton, 3);
      const accept = sentComponents[1].parameters[0].payload;
      await processCallbacks(event('in.mixed.accept', 'button', { text: buttons[2].text, payload: accept },
        at + 50, customer.phone.slice(1), outbound.metaId), '456');
      await expectConsentGroup(customer.id, 'OPTED_IN');
    });

    await t.test('authenticated message history shows submission and delivery while API sends are running', async () => {
      const { GET } = await import('../app/api/desk/[action]/route.ts');
      const { makeSession } = await import('../lib/auth.ts');
      const ctx = { params: Promise.resolve({ action: 'messages' }) };
      const url = 'http://127.0.0.1:3000/api/desk/messages';
      const cookie = 'desk_session=' + makeSession();
      assert.equal((await GET(new Request(url), ctx)).status, 401);

      const recipient = await db.contact.create({ data: {
        phone: '+919876543220', name: 'Status test', consent: true, consentStatus: 'OPTED_IN',
      } });
      const requestId = randomUUID();
      const providerId = 'wamid.history.progress';
      const mockedFetch = globalThis.fetch;
      let started, finish;
      const startedRequest = new Promise(resolve => { started = resolve; });
      const responseFromMeta = new Promise(resolve => { finish = resolve; });
      globalThis.fetch = () => { started(); return responseFromMeta; };
      const inProgress = send({ contactId: recipient.id, templateId: template.id, parameters: [], requestId });
      async function readStatus() {
        const response = await GET(new Request(url, { headers: { cookie } }), ctx);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return (await response.json()).find(message => message.requestId === requestId)?.status;
      }
      try {
        await Promise.race([startedRequest, inProgress]);
        assert.equal(await readStatus(), 'submitting');
        finish(Response.json({ messages: [{ id: providerId }] }));
        await inProgress;
        assert.equal(await readStatus(), 'accepted');
        await processCallbacks({
          object: 'whatsapp_business_account',
          entry: [{ changes: [{ field: 'messages', value: {
            metadata: { phone_number_id: '456' },
            statuses: [{ id: providerId, status: 'delivered', timestamp: String(at + 52) }],
          } }] }],
        }, '456');
        assert.equal(await readStatus(), 'delivered');
      } finally {
        finish(Response.json({ messages: [{ id: providerId }] }));
        await inProgress.catch(() => {});
        globalThis.fetch = mockedFetch;
      }
    });
    await t.test('a send report groups live results by code and excludes unrelated message history', async () => {
      const { GET } = await import('../app/api/desk/[action]/route.ts');
      const { makeSession } = await import('../lib/auth.ts');
      const group = await db.contactGroup.create({ data: { name: 'Report test' } });
      for (let i = 0; i < 9; i++) {
        await db.contact.create({ data: {
          name: 'Report contact ' + i, phone: '+91987654500' + i,
          consent: i < 8, consentStatus: i < 8 ? 'OPTED_IN' : 'OPTED_OUT',
          groups: { create: { groupId: group.id } },
        } });
      }
      const batchId = randomUUID();
      const url = 'http://127.0.0.1:3000/api/desk/send-reports?id=' + batchId;
      const ctx = { params: Promise.resolve({ action: 'send-reports' }) };
      const headers = { cookie: 'desk_session=' + makeSession() };
      assert.equal((await GET(new Request(url), ctx)).status, 401);
      async function report() {
        const response = await GET(new Request(url, { headers }), ctx);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const [result] = await response.json();
        return result;
      }
      const input = { groupId: group.id, batchId, templateId: template.id, parameters: [] };
      const mock = globalThis.fetch;
      let calls = 0;
      try {
        globalThis.fetch = async (_url, options) => {
          calls++;
          const message = JSON.parse(options.body);
          if (calls === 1) {
            const live = await report();
            assert.equal(live.awaiting, 1);
            assert.equal(live.unsubmitted, 7);
            assert.equal(live.finishedAt, null);
            return Response.json({ error: { code: 131049, message: 'Marketing delivery limit' } }, { status: 400 });
          }
          if (calls === 8) throw new Error('Simulated network interruption');
          return Response.json({ messages: [{ id: 'wamid.report.' + message.to.at(-1) }] });
        };
        await sendGroup(input);
        assert.deepEqual(await sendGroup(input), { alreadyRecorded: true });
        assert.equal(calls, 8);
      } finally {
        globalThis.fetch = mock;
      }
      const statuses = [
        { id: 'wamid.report.1', status: 'failed', errors: [{ code: 131049 }] },
        { id: 'wamid.report.2', status: 'failed', errors: [{ code: 131026 }] },
        { id: 'wamid.report.3', status: 'failed', errors: [{ code: 130472 }] },
        { id: 'wamid.report.4', status: 'failed' },
        { id: 'wamid.report.5', status: 'read' },
        { id: 'wamid.report.5', status: 'failed', errors: [{ code: 131049 }] },
      ];
      await processCallbacks({
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'messages', value: {
          metadata: { phone_number_id: '456' },
          statuses: [...statuses, statuses[0]],
        } }] }],
      }, '456');
      await db.message.createMany({ data: Array.from({ length: 251 }, () => ({
        phone: '+919876545009', direction: 'OUT', body: 'Older app or another send',
        status: 'failed', errorCode: '131049',
      })) });
      const result = await report();
      assert.equal(result.recipient, group.name);
      assert.equal(result.eligible, 8);
      assert.equal(result.skipped, 1);
      assert.equal(result.failed, 5);
      assert.equal(result.delivered, 1);
      assert.equal(result.read, 1);
      assert.equal(result.unconfirmed, 1);
      assert.equal(result.awaiting, 1);
      assert.equal(result.unsubmitted, 0);
      assert.ok(result.finishedAt);
      assert.deepEqual(result.failures, [
        { code: '131049', count: 2 }, { code: null, count: 1 },
        { code: '130472', count: 1 }, { code: '131026', count: 1 },
      ]);
    });
    await t.test('an optional group audience includes eligible 130472 contacts once and rechecks review before submitting', async () => {
      const { POST } = await import('../app/api/desk/[action]/route.ts');
      const { makeSession } = await import('../lib/auth.ts');
      const group = await db.contactGroup.create({ data: { name: 'Experiment retry group' } });
      const now = Date.now();
      async function fixture(index, { member = false, consent = true, failure = {}, inbound, newer = false } = {}) {
        const phone = '+91987654600' + index;
        const contact = await db.contact.create({ data: {
          phone, name: 'Retry contact ' + index,
          consent, consentStatus: consent ? 'OPTED_IN' : 'OPTED_OUT',
          ...(member ? { groups: { create: { groupId: group.id } } } : {}),
        } });
        if (failure) {
          await db.message.create({ data: {
            phone, direction: 'OUT', body: 'Previous offer', status: 'failed',
            createdAt: new Date(now - 48 * 3600000), errorCode: '130472', ...failure,
          } });
        }
        if (inbound !== undefined) {
          await db.message.create({ data: {
            phone, direction: 'IN', body: 'Hello', status: 'received', metaId: 'wamid.retry.in.' + index,
            createdAt: new Date(now - inbound * 3600000),
          } });
        }
        if (newer) {
          await db.message.create({ data: {
            phone, direction: 'OUT', body: 'More recent offer', status: 'delivered',
            createdAt: new Date(now - 3600000),
          } });
        }
        return contact;
      }
      const regular = await fixture(0, { member: true, failure: null });
      const member = await fixture(1, { member: true, inbound: 2 });
      const expired = await fixture(2, { member: true, inbound: 24 });
      const extra = await fixture(3, { inbound: 1, failure: { errorCode: null, error: '130472 · Experiment' } });
      await fixture(4, { inbound: 1, consent: false });
      await fixture(5, { inbound: 1, newer: true });
      await fixture(6, { inbound: 1, failure: { errorCode: '131049' } });
      await fixture(7);
      await fixture(8, { inbound: -1 });
      const origin = 'http://127.0.0.1:3000';
      const input = { groupId: group.id, templateId: template.id, parameters: [] };
      const authenticated = { host: '127.0.0.1:3000', origin, cookie: 'desk_session=' + makeSession(), 'content-type': 'application/json' };
      const request = (action, body, headers = authenticated) => POST(
        new Request(origin + '/api/desk/' + action, { method: 'POST', headers, body: JSON.stringify(body) }),
        { params: Promise.resolve({ action }) },
      );
      assert.equal((await request('preview-experiment-audience', input, {})).status, 401);
      assert.equal((await request('preview-experiment-audience', { ...input, purpose: 'OPT_IN' })).status, 409);
      const preview = await request('preview-experiment-audience', input);
      assert.equal(preview.status, 200);
      const { reference, ...counts } = await preview.json();
      assert.deepEqual(counts, { eligible: 3, added: 1, deferred: 1, campaignSkipped: 0 });
      const outgoing = { ...input, batchId: randomUUID(), includeExperimentRecipients: true, audienceReference: reference };
      const attempts = graphCalls.length;
      // Opening a new window after review requires a fresh confirmation.
      const recent = await db.message.create({ data: {
        phone: expired.phone, direction: 'IN', status: 'received', body: 'Hello again',
        metaId: 'wamid.retry.opened-after-review', createdAt: new Date(),
      } });
      assert.equal((await request('send-group', outgoing)).status, 409);
      assert.equal(graphCalls.length, attempts);
      await db.message.delete({ where: { id: recent.id } });
      const completed = await request('send-group', outgoing);
      assert.equal(completed.status, 200);
      assert.deepEqual(graphCalls.slice(attempts).map(call => call.to).sort(), [regular, member, extra].map(c => c.phone.slice(1)).sort());
      assert.equal((await completed.json()).skipped, 1);
      assert.equal(await db.contactGroupMembership.count({ where: { groupId: group.id, contactId: extra.id } }), 0);
    });
    await t.test('campaigns retain one send attempt per phone across overlapping batches and concurrent single sends', async () => {
      const { GET, POST } = await import('../app/api/desk/[action]/route.ts');
      const { makeSession } = await import('../lib/auth.ts');
      const origin = 'http://127.0.0.1:3000';
      const headers = { host: '127.0.0.1:3000', origin, cookie: 'desk_session=' + makeSession(), 'content-type': 'application/json' };
      const post = (action, body) => POST(new Request(origin + '/api/desk/' + action, {
        method: 'POST', headers, body: JSON.stringify(body),
      }), { params: Promise.resolve({ action }) });
      const get = (action, query) => GET(new Request(origin + '/api/desk/' + action + '?' + query, { headers }),
        { params: Promise.resolve({ action }) });
      const groups = await Promise.all(['Campaign first batch', 'Campaign second batch'].map(name => db.contactGroup.create({ data: { name } })));
      async function member(index, groupIds) {
        return db.contact.create({ data: {
          name: 'Campaign recipient ' + index, phone: '+91987654700' + index,
          consent: true, consentStatus: 'OPTED_IN',
          groups: { create: groupIds.map(groupId => ({ groupId })) },
        } });
      }
      const first = await member(0, [groups[0].id, groups[1].id]);
      const second = await member(1, [groups[1].id]);
      const concurrent = await member(2, []);
      const base = { templateId: template.id, parameters: [] };
      async function groupSend(groupId, campaign) {
        const input = { ...base, groupId, campaign, batchId: randomUUID() };
        const preview = await post('preview-send-audience', input);
        assert.equal(preview.status, 200);
        const { reference, eligible, campaignSkipped } = await preview.json();
        const result = await post('send-group', { ...input, audienceReference: reference });
        return { eligible, campaignSkipped, result, batchId: input.batchId };
      }
      const callsBefore = graphCalls.length;
      const original = await groupSend(groups[0].id, 'auto');
      assert.equal(original.result.status, 200);
      const [originalReport] = await (await get('send-reports', 'id=' + original.batchId)).json();
      const campaign = originalReport.campaignNumber;
      assert.ok(campaign > 0);
      const choices = await (await get('campaigns', 'templateId=' + template.id)).json();
      assert.ok(choices.some(choice => choice.number === campaign));
      const later = await groupSend(groups[1].id, 'auto');
      assert.equal(later.result.status, 200);
      assert.equal(later.eligible, 1);
      assert.equal(later.campaignSkipped, 1);
      assert.deepEqual(graphCalls.slice(callsBefore).map(call => call.to), [first.phone.slice(1), second.phone.slice(1)]);

      const parallel = await Promise.all([1, 2].map(() => post('send', {
        ...base, campaign, contactId: concurrent.id, requestId: randomUUID(),
      })));
      assert.deepEqual(parallel.map(response => response.status).sort(), [200, 409]);
      const duplicate = parallel.find(response => response.status === 409);
      assert.match((await duplicate.json()).error, /already has a send attempt/);
      assert.equal(graphCalls.filter(call => call.to === concurrent.phone.slice(1)).length, 1);
      const reports = await (await get('send-reports', 'campaign=' + campaign)).json();
      assert.equal(reports.length, 3);
      assert.equal(reports.find(report => report.id === later.batchId).campaignSkipped, 1);
      assert.equal(reports.every(report => report.campaignNumber === campaign), true);

      const retryInput = { ...base, groupId: groups[1].id, campaign, retryMarketingLimit: true };
      const previewRetry = async () => (await post('preview-send-audience', retryInput)).json();
      const originalAttempt = await db.message.findFirstOrThrow({ where: { campaignNumber: campaign, phone: first.phone } });
      await db.message.update({ where: { id: originalAttempt.id }, data: { status: 'failed', errorCode: '131049' } });
      assert.equal((await previewRetry()).marketingRetries, 0);
      await db.message.update({
        where: { id: originalAttempt.id }, data: { updatedAt: new Date(Date.now() - 25 * 3600000) },
      });
      const retryReview = await previewRetry();
      assert.equal(retryReview.marketingRetries, 1);
      assert.equal(retryReview.eligible, 1);
      const retryCalls = graphCalls.length;
      await Promise.all([1, 2].map(() => post('send-group', {
        ...retryInput, batchId: randomUUID(), audienceReference: retryReview.reference,
      })));
      assert.deepEqual(graphCalls.slice(retryCalls).map(call => call.to), [first.phone.slice(1)]);
      const history = await db.message.findMany({
        where: { campaignNumber: campaign, phone: first.phone }, orderBy: { campaignAttempt: 'asc' },
      });
      assert.deepEqual(history.map(attempt => [attempt.campaignAttempt, attempt.status]), [[0, 'failed'], [1, 'accepted']]);
      assert.equal((await previewRetry()).marketingRetries, 0);

      const another = await groupSend(groups[1].id, 'new');
      assert.equal(another.result.status, 200);
      assert.equal(another.eligible, 2);
      assert.equal(another.campaignSkipped, 0);
      const [newReport] = await (await get('send-reports', 'id=' + another.batchId)).json();
      assert.notEqual(newReport.campaignNumber, campaign);

      const other = await db.template.findUniqueOrThrow({ where: { name_language: { name: 'different', language: 'en_US' } } });
      assert.equal((await post('preview-send-audience', { groupId: groups[1].id, templateId: other.id, campaign })).status, 409);
      const firstAutomatic = await Promise.all([1, 2].map(() => post('send', {
        ...base, templateId: other.id, campaign: 'auto', contactId: concurrent.id, requestId: randomUUID(),
      })));
      assert.deepEqual(firstAutomatic.map(response => response.status).sort(), [200, 409]);
      assert.equal(await db.campaign.count({ where: { templateId: other.id } }), 1);
    });
    await t.test('only unavailable templates can be removed and sync restores them when Meta lists them again', async () => {
      const { removeUnavailableTemplate, sync } = await import('../lib/desk.ts');
      await assert.rejects(removeUnavailableTemplate({ id: template.id }), /Only unavailable/);
      const fixture = {
        id: '123987', name: 'removed_template_test', language: 'en_US',
        category: 'MARKETING', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hello' }],
      };
      const stored = await db.template.create({ data: {
        metaId: fixture.id, name: fixture.name, language: fixture.language, category: fixture.category,
        status: 'UNAVAILABLE', components: fixture.components, body: 'Hello',
      } });
      await removeUnavailableTemplate({ id: stored.id });
      await removeUnavailableTemplate({ id: stored.id });
      assert.ok(!(await state()).templates.some(t => t.id === stored.id));
      const mock = globalThis.fetch;
      try {
        globalThis.fetch = async () => Response.json({ data: [] });
        await sync();
        assert.ok(!(await state()).templates.some(t => t.id === stored.id));
        globalThis.fetch = async () => Response.json({ data: [fixture] });
        await sync();
        assert.equal((await state()).templates.find(t => t.id === stored.id)?.status, 'APPROVED');
      } finally {
        globalThis.fetch = mock;
      }
    });
  } finally {
    globalThis.fetch=originalFetch;
    if(client)await client.$disconnect();
    await source.$executeRawUnsafe('DROP DATABASE IF EXISTS "'+database+'" WITH (FORCE)');
    await source.$disconnect();
    for(const key of Object.keys(process.env))if(!(key in originalEnv))delete process.env[key];
    Object.assign(process.env,originalEnv);
  }
});
