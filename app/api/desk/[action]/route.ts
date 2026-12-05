import { Prisma } from '@prisma/client';
import { isAuthorized, isSameOrigin } from '@/lib/auth';
import { contact, createGroup, deleteContact, deleteGroup, previewGroupAudience, recentMessages, removeUnavailableTemplate, saveConsentSettings, send, sendGroup, state, submitTemplate, sync } from '@/lib/desk';
import { credentials, DeskError, graph } from '@/lib/meta';
import { sendReports } from '@/lib/send-reports';
import { campaignNumber, listCampaigns } from '@/lib/campaigns';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Context = { params: Promise<{action:string}> };

function reply(data: unknown, status = 200) {
  return Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
}

function failure(e: unknown) {
  if (e instanceof DeskError) return reply({error:e.message},e.status);
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2002') return reply({error:'This entry already exists. Refresh to see its current state.'},409);
    if (e.code === 'P2025') return reply({error:'The selected item no longer exists.'},404);
  }
  return reply({error:'The database is unavailable or could not save this change. Check the PostgreSQL connection and applied migrations.'},503);
}

export async function GET(req: Request, ctx: Context) {
  if (!isAuthorized(req)) return reply({error:'Sign in to continue.'},401);
  const { action } = await ctx.params;
  try {
    if (action === 'messages') return reply(await recentMessages());
    if (action === 'campaigns') {
      const templateId = new URL(req.url).searchParams.get('templateId');
      if (!templateId || templateId.length > 64) throw new DeskError('Choose a valid template.');
      return reply(await listCampaigns(templateId));
    }
    if (action === 'send-reports') {
      const params = new URL(req.url).searchParams;
      const id = params.get('id');
      if (id !== null && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
        throw new DeskError('Invalid send reference.');
      }
      const campaign = params.get('campaign');
      return reply(await sendReports(id ?? undefined, campaign === null ? undefined : campaignNumber(campaign)));
    }
    if (action === 'state') return reply(await state());
    return reply({error:'Unknown endpoint.'},404);
  } catch (e) { return failure(e); }
}

export async function POST(req: Request, ctx: Context) {
  if (!isAuthorized(req)) return reply({error:'Sign in to continue.'},401);
  if (!isSameOrigin(req)) return reply({error:'Use the signed-in dashboard to make changes.'},403);
  if (!req.headers.get('content-type')?.startsWith('application/json')) return reply({error:'Expected JSON.'},415);
  try {
    const raw = await req.text();
    if (raw.length > 32000) return reply({error:'Request too large.'},413);
    let input;
    try { input = JSON.parse(raw); } catch { return reply({error:'Invalid JSON.'},400); }
    if (!input || Array.isArray(input) || typeof input !== 'object') return reply({error:'Expected a JSON object.'},400);
    switch ((await ctx.params).action) {
      case 'contacts': await contact(input); break;
      case 'delete-contact': await deleteContact(input); break;
      case 'groups': await createGroup(input); break;
      case 'delete-group': await deleteGroup(input); break;
      case 'consent-settings': await saveConsentSettings(input); break;
      case 'templates': await submitTemplate(input); break;
      case 'remove-template': await removeUnavailableTemplate(input); break;
      case 'send': await send(input); break;
      case 'send-group': return reply(await sendGroup(input));
      case 'preview-experiment-audience': return reply(await previewGroupAudience({...input, includeExperimentRecipients: true}));
      case 'preview-send-audience': return reply(await previewGroupAudience(input));
      case 'sync': await sync(); break;
      case 'check': {
        const config = credentials();
        const [number, account] = await Promise.all([
          graph<{display_phone_number:string}>(config.phoneNumberId + '?fields=display_phone_number'),
          graph<{name:string}>(config.accountId + '?fields=name'),
        ]);
        return reply({ok:true,phone:number.display_phone_number,account:account.name});
      }
      default: return reply({error:'Unknown endpoint.'},404);
    }
    return reply({ok:true});
  } catch (e) { return failure(e); }
}

