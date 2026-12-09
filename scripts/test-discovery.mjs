// Offline checks for backend/discovery.js analysis. Run: node scripts/test-discovery.mjs
import { analyzeProjectFile, buildRecords, evaluateSpecFile, joinRoute, parseControllers, parseMinimalApis, parseSwaggerConfig, readmeExcerpt, sensitiveReason, slugify } from '../backend/discovery.js'
import { applyNaming, buildDraftSpec, diffSpecs, parseModels, parseProjectConfig, validateOpenApi, xmlDoc } from '../backend/openapiDraft.js'
import { nextRunAt } from '../backend/azureDevOps.js'

let failed = 0
function check(name, pass, detail = '') {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : JSON.stringify(detail)?.slice(0, 300))
}

const controller = `
using Microsoft.AspNetCore.Mvc;
namespace Coaction.BookingApi.Controllers;

// [HttpDelete("commented-out")] must be ignored
[ApiController]
[Route("api/v{version:apiVersion}/[controller]")]
[Authorize]
public class BookingsController : ControllerBase
{
    private const string Note = "[HttpPut(\\"inside-string\\")]";

    [HttpGet("{id:int}")]
    [ProducesResponseType(typeof(BookingDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<BookingDto>> GetById(int id) { return Ok(); }

    [HttpPost]
    [AllowAnonymous]
    [ProducesResponseType<BookingResult>(201)]
    public IActionResult Create([FromBody] CreateBookingRequest request, CancellationToken token) { return Ok(); }

    /* [HttpPatch("block-comment")] */
    [HttpPut("~/legacy/bookings/{id}")]
    public IActionResult Legacy(string id) => Ok();
}

public class Helper { [HttpGet("nope")] public void X() {} }
`
const endpoints = parseControllers('/src/Coaction.BookingApi/Controllers/BookingsController.cs', controller)
const byKey = Object.fromEntries(endpoints.map((e) => [`${e.method} ${e.path}`, e]))
check('controller: 3 endpoints, comments/strings ignored', endpoints.length === 3, endpoints.map((e) => `${e.method} ${e.path}`))
check('controller: class route + [controller] + constraint', Boolean(byKey['GET /api/v{version}/Bookings/{id}']), Object.keys(byKey))
check('controller: inherits class [Authorize]', byKey['GET /api/v{version}/Bookings/{id}']?.auth === 'required')
check('controller: responses from ProducesResponseType', JSON.stringify(byKey['GET /api/v{version}/Bookings/{id}']?.responses) === JSON.stringify([{ status: 200, type: 'BookingDto' }, { status: 404, type: '' }]), byKey['GET /api/v{version}/Bookings/{id}']?.responses)
check('controller: [HttpPost] without template', byKey['POST /api/v{version}/Bookings']?.action === 'Create')
check('controller: [AllowAnonymous] overrides', byKey['POST /api/v{version}/Bookings']?.auth === 'anonymous')
check('controller: [FromBody] request type', byKey['POST /api/v{version}/Bookings']?.requestType === 'CreateBookingRequest')
check('controller: generic ProducesResponseType<T>', byKey['POST /api/v{version}/Bookings']?.responses?.[0]?.type === 'BookingResult')
check('controller: ~/ absolute route', Boolean(byKey['PUT /legacy/bookings/{id}']))
check('controller: line numbers', byKey['GET /api/v{version}/Bookings/{id}']?.line === 13, byKey['GET /api/v{version}/Bookings/{id}']?.line)

const primary = `
[ApiController]
[Route("v{version:apiVersion}/booking/health")]
public sealed class HealthControllerV1(
    ILogger<HealthControllerV1> logger, IOptions<Settings> options) : ControllerBase
{
    [HttpGet("healthcheck")]
    public IActionResult Check() => Ok();
}
public partial class Program;
`
const primaryEndpoints = parseControllers('/src/Api/Features/V1/Controllers/HealthControllerV1.cs', primary)
check('controller: primary constructor + V1 suffix', primaryEndpoints.length === 1 && primaryEndpoints[0].path === '/v{version}/booking/health/healthcheck', primaryEndpoints)

const program = `
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSwaggerGen(c => {
  c.SwaggerDoc("v1", new OpenApiInfo { Title = "Booking API", Version = "v1", Description = "Books policies.", Contact = new OpenApiContact { Name = "Team" } });
});
var app = builder.Build();
app.UseSwagger();
app.UseSwaggerUI(c => c.SwaggerEndpoint("/swagger/v1/swagger.json", "v1"));
var quotes = app.MapGroup("/api/quotes");
quotes.MapGet("/{id}", (int id) => id).RequireAuthorization();
app.MapPost("health", () => "ok").AllowAnonymous();
// app.MapDelete("/commented", () => 1);
var text = "app.MapPut(\\"/in-string\\", x)";
`
const minimal = parseMinimalApis('/src/Api/Program.cs', program)
check('minimal: 2 endpoints, comment/string ignored', minimal.length === 2, minimal.map((e) => `${e.method} ${e.path}`))
check('minimal: MapGroup prefix + RequireAuthorization', minimal[0]?.path === '/api/quotes/{id}' && minimal[0]?.auth === 'required', minimal[0])
check('minimal: AllowAnonymous', minimal[1]?.path === '/health' && minimal[1]?.auth === 'anonymous', minimal[1])
const swagger = parseSwaggerConfig('/src/Api/Program.cs', program)
check('swagger: title/version/description', swagger?.title === 'Booking API' && swagger.version === 'v1' && swagger.description === 'Books policies.', swagger)
check('swagger: endpoint path', swagger?.uiEndpoint === '/swagger/v1/swagger.json')
check('swagger: none when not configured', parseSwaggerConfig('/x.cs', 'var a = 1;') === null)

const web = analyzeProjectFile('/src/Coaction.BookingApi/Coaction.BookingApi.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Swashbuckle.AspNetCore" Version="6.5.0" /></ItemGroup></Project>')
check('csproj: web API project', web.api && web.swaggerPackage && web.targetFramework === 'net8.0' && web.dir === '/src/Coaction.BookingApi', web)
check('csproj: test project skipped', !analyzeProjectFile('/tests/Coaction.BookingApi.Tests/Coaction.BookingApi.Tests.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="xunit" /><PackageReference Include="Microsoft.AspNetCore.Mvc.Testing" /></ItemGroup></Project>').api)
check('csproj: class library skipped', !analyzeProjectFile('/src/Core/Core.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>').api)

check('readme excerpt skips headings/badges/code', readmeExcerpt('# Booking API\n[![build](x)](y)\n\n```bash\nrm -rf /\n```\n\nThe Booking API binds **workers comp** policies for [partners](http://x).\n') === 'The Booking API binds workers comp policies for partners.')

const good = JSON.stringify({ openapi: '3.0.1', info: { title: 'Booking API', version: '1.0' }, paths: { '/bookings': { get: { responses: { 200: { description: 'ok' } } } } } })
check('spec: valid JSON with BOM', evaluateSpecFile('/src/Coaction.BookingApi/swagger.json', `\uFEFF${good}`)?.valid === true)
check('spec: archived folder not current', evaluateSpecFile('/docs/design-archive/v0/swagger.json', good)?.valid === false)
check('spec: no operations rejected', evaluateSpecFile('/a.json', JSON.stringify({ openapi: '3.0.0', info: { title: 'X' }, paths: {} }))?.valid === false)
check('spec: YAML reported, not imported', evaluateSpecFile('/a.yaml', 'openapi: 3.0.0\ninfo:\n  title: Y\n')?.valid === false)
check('spec: non-spec JSON ignored', evaluateSpecFile('/x.json', '{"name":"x"}') === null)

const specs = [evaluateSpecFile('/src/Coaction.BookingApi/swagger.json', good), evaluateSpecFile('/docs/design-archive/old.json', good)]
const project = { ...web, endpoints, swagger, readme: { path: '/README.md', excerpt: 'Books.' }, analyzedFiles: 2 }
const draftProject = { ...analyzeProjectFile('/src/Quotes/Quotes.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'), endpoints: minimal, swagger: null }
const emptyProject = { ...analyzeProjectFile('/src/Empty/Empty.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'), endpoints: [], swagger: null }
const built = buildRecords({ projects: [project, draftProject, emptyProject], specs })
check('records: spec project imports its spec', built.records.find((r) => r.projectPath === project.path)?.kind === 'spec')
check('records: project without spec becomes draft', built.records.find((r) => r.projectPath === draftProject.path)?.kind === 'draft')
check('records: draft has no spec', built.records.find((r) => r.kind === 'draft')?.spec === null)
check('records: empty web project skipped', !built.records.some((r) => r.projectPath === emptyProject.path) && built.skipped === 2, built.skipped)
check('records: actionable warnings', built.warnings.some((w) => /No OpenAPI specification found/.test(w.message)) && built.warnings.some((w) => /archive/.test(w.message)), built.warnings)

check('slug', slugify('Coaction.BookingApi') === 'coaction-booking-api' && slugify('***') === 'api')
check('joinRoute', joinRoute('api/x/', '/abs') === '/abs' && joinRoute('api/x', '{id}') === '/api/x/{id}' && joinRoute('', '') === '/')

const modelsSource = `
/// <summary>Booking request.</summary>
public sealed class CreateBookingRequest : BaseRequest
{
    /// <summary>Policy number.</summary>
    [Required, StringLength(20, MinimumLength = 5)]
    public string PolicyNumber { get; set; } = "";
    [JsonPropertyName("lob")] public LineOfBusiness Line { get; init; }
    public List<ItemV1>? Items { get; set; }
    [Range(0, 100)] public decimal? Rate { get; set; }
    [JsonIgnore] public string Internal { get; set; }
    public Dictionary<string, int> Counts { get; set; }
    public Unknown Mystery { get; set; }
    public class ItemV1 { public Guid Id { get; set; } }
}
public abstract class BaseRequest { public required DateOnly EffectiveDate { get; init; } }
public sealed record BookingDto(string Reference, int Status);
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum LineOfBusiness { WorkersComp, [EnumMember(Value = "gl")] GeneralLiability = 5 }
`
const parsedModels = parseModels('/src/Api/Models.cs', modelsSource)
const request = parsedModels.models.find((m) => m.name === 'CreateBookingRequest')
check('models: properties outside nested class only', request?.props.map((p) => p.name).join(',') === 'PolicyNumber,Line,Items,Rate,Internal,Counts,Mystery', request?.props.map((p) => p.name))
check('models: base + xml summary', request?.base === 'BaseRequest' && request.summary === 'Booking request.')
check('models: positional record', parsedModels.models.find((m) => m.name === 'BookingDto')?.props.length === 2)
check('models: enum values + EnumMember', JSON.stringify(parsedModels.enums[0]?.members) === JSON.stringify([{ name: 'WorkersComp', value: 0, jsonName: '' }, { name: 'GeneralLiability', value: 5, jsonName: 'gl' }]), parsedModels.enums[0])
check('naming: System.Text.Json camelCase', applyNaming('PolicyNumber', 'camel') === 'policyNumber' && applyNaming('ID', 'camel') === 'id' && applyNaming('IOStream', 'camel') === 'ioStream')
check('xml doc: summary/param/response', JSON.stringify(xmlDoc('/// <summary>Get <see cref="T:Foo"/>.</summary>\n/// <param name="id">The id.</param>\n/// <response code="404">Missing.</response>')) === JSON.stringify({ summary: 'Get Foo.', remarks: '', returns: '', params: { id: 'The id.' }, responses: { 404: 'Missing.' } }))

const config = parseProjectConfig([{ path: '/src/Api/Program.cs', raw: 'builder.Services.AddAuthentication().AddJwtBearer(o => {});\nservices.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1, 0); });' }])
check('config: jwt + default version', config.jwt?.line === 1 && config.defaultVersion === '1.0' && config.versioning)
const draftEndpoints = parseControllers('/src/Coaction.BookingApi/Controllers/BookingsController.cs', controller)
const draft = buildDraftSpec({ title: 'Booking API', endpoints: draftEndpoints, modelList: parsedModels.models, enumList: parsedModels.enums, config, swagger: null, readme: 'Books.', provenance: { commit: 'abc' } })
const bookingSchema = draft.spec.components.schemas.CreateBookingRequest
const own = bookingSchema?.allOf?.[1]
check('draft: valid OpenAPI 3.0', draft.validation.valid, draft.validation.errors)
check('draft: inheritance via allOf', bookingSchema?.allOf?.[0]?.$ref === '#/components/schemas/BaseRequest')
check('draft: validation attributes', own?.properties?.policyNumber?.maxLength === 20 && own.properties.policyNumber.minLength === 5 && own.required?.includes('policyNumber') && own.properties.rate?.maximum === 100, own?.properties?.policyNumber)
check('draft: JsonPropertyName + string enum', own?.properties?.lob?.$ref === '#/components/schemas/LineOfBusiness' && JSON.stringify(draft.spec.components.schemas.LineOfBusiness.enum) === '["WorkersComp","gl"]')
check('draft: JsonIgnore excluded, collections + dictionaries', !own?.properties?.internal && own?.properties?.items?.type === 'array' && own.properties.counts?.additionalProperties?.type === 'integer')
check('draft: unresolved types reported, not invented', draft.stats.unresolved.includes('Unknown') && /Unresolved/.test(own?.properties?.mystery?.description || ''))
const getOp = draft.spec.paths['/api/v{version}/Bookings/{id}']?.get
check('draft: path params typed from signature/constraint', getOp?.parameters?.find((p) => p.name === 'id')?.schema?.type === 'integer' && getOp.parameters.find((p) => p.name === 'version')?.schema?.enum?.[0] === '1.0', getOp?.parameters)
check('draft: declared responses with resolved models', Boolean(getOp?.responses?.['404']) && getOp.responses['200'].content['application/json'].schema.$ref === '#/components/schemas/BookingDto', getOp?.responses)
check('draft: bearer only where [Authorize] + AddJwtBearer', JSON.stringify(getOp?.security) === '[{"Bearer":[]}]' && JSON.stringify(draft.spec.paths['/api/v{version}/Bookings']?.post?.security) === '[]' && draft.spec.components.securitySchemes?.Bearer?.scheme === 'bearer')
check('validator: catches bad refs and missing path params', validateOpenApi({ openapi: '3.0.3', info: { title: 'x', version: '1' }, paths: { '/a/{id}': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Nope' } } } } } } } } }).errors.length === 2)
check('sensitive samples rejected', sensitiveReason({ policy: { password: 'x' } }) === 'field "password"' && sensitiveReason({ token: 'eyJabcdefghij.eyJabcdefghij.abcdefghijk' }) === 'token-like value' && sensitiveReason({ fein: '12-3456789', name: 'Acme' }) === '')
check('yaml spec imported', evaluateSpecFile('/api.yaml', 'openapi: 3.0.0\ninfo:\n  title: Y\n  version: "1"\npaths:\n  /a:\n    get:\n      responses:\n        "200":\n          description: ok\n')?.valid === true)

const base = draft.spec
const clone = () => JSON.parse(JSON.stringify(base))
check('diff: identical specs are documentation-only', diffSpecs(base, clone()).changeType === 'documentation')
const removedOp = clone(); delete removedOp.paths['/legacy/bookings/{id}']
check('diff: removed operation is breaking', diffSpecs(base, removedOp).breaking && diffSpecs(base, removedOp).details[0].includes('removed PUT /legacy/bookings/{id}'))
const addedOp = clone(); addedOp.paths['/extra'] = { get: { responses: { 200: { description: 'ok' } } } }
check('diff: added operation is non-breaking', diffSpecs(base, addedOp).changeType === 'non-breaking')
const newRequired = clone(); newRequired.components.schemas.BaseRequest.properties.channel = { type: 'string' }; newRequired.components.schemas.BaseRequest.required.push('channel')
check('diff: new required request field is breaking', diffSpecs(base, newRequired).details.some((line) => line.startsWith('Breaking') && line.includes('channel')))
const typeChange = clone(); typeChange.components.schemas.BookingDto.properties.status = { type: 'string' }
check('diff: response field type change is breaking', diffSpecs(base, typeChange).details.some((line) => line.includes('"status" changed integer → string')))

const t0 = '2026-11-17T10:00:00.000Z'
check('schedule: manual sources never run', nextRunAt({ sync_mode: 'Manual', last_discovery_at: t0 }) === null)
check('schedule: default 15 minutes', nextRunAt({ sync_mode: 'On schedule', last_discovery_at: t0 }).toISOString() === '2026-11-17T10:15:00.000Z')
check('schedule: failures back off exponentially (capped 8x)', nextRunAt({ sync_mode: 'On schedule', sync_interval_minutes: 10, last_discovery_at: t0, sync_history: [{ status: 'failed' }, { status: 'failed' }, { status: 'completed' }] }).toISOString() === '2026-11-17T10:40:00.000Z' && nextRunAt({ sync_mode: 'On schedule', sync_interval_minutes: 10, last_discovery_at: t0, sync_history: Array(6).fill({ status: 'failed' }) }).toISOString() === '2026-11-17T11:20:00.000Z')

console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
