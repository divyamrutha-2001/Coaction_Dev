// Walkthrough slides and tutorial scenes, generated from the same workflow definition as the reading guide and guided
// execution. Learning content only: nothing here calls an API.

const placeholderFor = (input) => (input.secret ? `<${input.name}>` : input.example != null && input.example !== '' ? String(input.example) : `<${input.name}>`)

/** HTTP request text with placeholders only (never real values), for copying into a client. */
export function httpExample(definition, step, operation = step?.operation) {
  if (!operation?.method) return ''
  const mappings = definition.mappings.filter((mapping) => mapping.to.step === step.id)
  const inputs = step.role === 'call' ? operation.inputs || [] : step.inputs || []
  let path = operation.path
  for (const input of inputs.filter((entry) => entry.in === 'path')) {
    const mapped = mappings.find((mapping) => mapping.to.in === 'path' && mapping.to.name === input.name)
    path = path.replace(`{${input.name}}`, mapped ? `<${input.name} from step ${stepNumber(definition, mapped.from.step)}>` : placeholderFor(input))
  }
  const query = inputs.filter((input) => input.in === 'query' && input.required).map((input) => `${input.name}=${placeholderFor(input)}`)
  const lines = [`${operation.method} ${path}${query.length ? `?${query.join('&')}` : ''}`]
  for (const mapping of mappings.filter((entry) => entry.to.in === 'header')) lines.push(`${mapping.to.name}: ${mapping.template.replace('{value}', `<${mapping.from.output === 'access_token' ? 'access-token' : mapping.from.output}>`)}`)
  if (inputs.some((input) => input.key === 'manual:authorization')) lines.push('Authorization: Bearer <access-token>')
  for (const input of inputs.filter((entry) => entry.in === 'header' && entry.required)) lines.push(`${input.name}: ${placeholderFor(input)}`)
  if (operation.contentType) lines.push(`Content-Type: ${operation.contentType}`)
  if (operation.request?.body !== undefined && operation.request?.body !== null) {
    const body = typeof operation.request.body === 'string' ? operation.request.body : JSON.stringify(operation.request.body, null, 2)
    // Redacted example values read better as named placeholders.
    lines.push('', body.replace(/"([^"]+)": "<redacted>"/g, '"$1": "<$1>"'))
  }
  return lines.join('\n')
}

/** curl equivalent of httpExample; the environment base URL is a placeholder because environments are chosen at run time. */
export function curlExample(definition, step, operation = step?.operation) {
  const text = httpExample(definition, step, operation)
  if (!text) return ''
  const [head, ...rest] = text.split('\n')
  const blank = rest.indexOf('')
  const headers = (blank === -1 ? rest : rest.slice(0, blank)).filter(Boolean)
  const body = blank === -1 ? null : rest.slice(blank + 1).join('\n')
  const [method, path] = head.split(' ')
  return [`curl -X ${method} "<environment-base-url>${path}"`, ...headers.map((header) => `  -H "${header.replace(/"/g, '\\"')}"`), ...(body ? [`  -d '${body.replace(/'/g, "'\\''")}'`] : [])].join(' \\\n')
}

export function stepNumber(definition, stepId) {
  return definition.steps.findIndex((step) => step.id === stepId) + 1
}



/**
 * Ordered learning slides. Each slide says which diagram nodes to highlight (`focus`) and which mapping (`edge`) to animate,
 * so the walkthrough and the animated tutorial show the same thing.
 */
export function buildSlides(definition) {
  const slides = []
  const call = definition.steps.find((step) => step.role === 'call')
  const token = definition.steps.find((step) => step.role === 'token')
  const upstream = definition.steps.filter((step) => step.role === 'upstream')
  const names = definition.apis.map((api) => api.name)

  slides.push({
    id: 'intro',
    kind: 'intro',
    title: `What ${definition.apiName} does`,
    body: [
      definition.description || `${definition.apiName} has no description in its specification.`,
      names.length > 1 ? `This workflow uses ${names.length} APIs in order: ${definition.steps.filter((step) => step.apiName).map((step) => step.apiName).join(' → ')}.` : `This workflow calls ${definition.apiName}${token ? ' after you have an access token' : ''}.`,
    ].join(' '),
    focus: definition.steps.map((step) => step.id),
    links: [],
  })

  if (token) {
    if (token.mode === 'api' && token.operation?.method) {
      slides.push({ id: 'token-open', kind: 'open', title: `Open ${token.apiName}`, body: `${token.apiName} issues the access token. Review its details before you continue.`, focus: [token.id], links: token.links || [], status: token.status, warning: token.blockers?.[0] || null })
      slides.push({
        id: 'token-get',
        kind: 'token',
        title: 'Get the access token',
        body: `Call ${token.operation.method} ${token.operation.path}. Send your credentials and keep the ${token.outputs.find((output) => output.key === 'access_token')?.path || 'token'} value from the response.${token.outputs.some((output) => output.key === 'expires_in') ? ' The response also says when the token expires (expires_in).' : ''}`,
        focus: [token.id],
        inputs: token.inputs,
        outputs: token.outputs,
        code: { label: 'Token request', text: httpExample(definition, token) },
        status: token.status,
        warning: token.blockers?.[0] || null,
      })
    } else {
      slides.push({ id: 'token-source', kind: 'token', title: 'Get an access token', body: token.explanation, focus: [token.id], status: token.status, warning: token.blockers?.[0] || null, inputs: token.mode === 'manual' ? token.inputs : [], outputs: [] })
    }
    const mapping = definition.mappings.find((entry) => entry.from.step === token.id)
    if (mapping) slides.push({ id: 'token-pass', kind: 'pass', title: 'Pass the token to the next API', body: `Send it with every call to ${call.apiName} as ${mapping.to.name}: ${mapping.template.replace('{value}', '<access-token>')}. Never paste real tokens into tickets, chat or documentation.`, focus: [token.id, call.id], edge: mapping.id, value: 'access_token', status: mapping.status })
  }

  for (const step of upstream) {
    const number = stepNumber(definition, step.id)
    slides.push({ id: `${step.id}-call`, kind: 'upstream', title: `Step ${number}: call ${step.apiName}`, body: step.explanation, focus: [step.id], inputs: step.inputs, outputs: step.outputs, code: step.operation?.method ? { label: `${step.apiName} request`, text: httpExample(definition, step) } : null, links: step.links || [], status: step.status, warning: step.blockers?.[0] || null })
    const mapping = definition.mappings.find((entry) => entry.from.step === step.id)
    if (mapping) slides.push({ id: `${step.id}-pass`, kind: 'pass', title: `Use ${step.outputs[0]?.name || 'the value'} in ${call.apiName}`, body: `Take ${step.outputs[0]?.path} from the ${step.apiName} response and send it as ${mapping.to.name} (${mapping.to.in}) to ${call.apiName}.`, focus: [step.id, call.id], edge: mapping.id, value: step.outputs[0]?.name, status: mapping.status })
  }

  if (call?.operation) {
    slides.push({ id: 'call-swagger', kind: 'swagger', title: `Open ${call.apiName} in Swagger`, body: `Swagger lists every operation and its schema. Use Try it out there only with an approved environment; opening it doesn't send anything.`, focus: [call.id], links: (call.links || []).filter((link) => link.kind === 'swagger' || link.kind === 'details') })
    const required = call.inputs.filter((input) => input.required)
    slides.push({
      id: 'call-prepare',
      kind: 'prepare',
      title: 'Prepare the request and review the response',
      body: [
        `${call.operation.method} ${call.operation.path}${call.operation.summary ? ` — ${call.operation.summary}` : ''}.`,
        required.length ? `Required: ${required.map((input) => `${input.name} (${input.in})`).join(', ')}.` : 'No required parameters are documented.',
        call.operation.response?.status ? `A successful call returns ${call.operation.response.status}${call.operation.response.description ? ` (${call.operation.response.description})` : ''}.` : 'No success response is documented.',
      ].join(' '),
      focus: [call.id],
      inputs: call.inputs,
      outputs: call.outputs,
      code: { label: 'Request', text: httpExample(definition, call) },
      response: call.operation.response?.body ? { label: `Response · ${call.operation.response.status}`, text: typeof call.operation.response.body.body === 'string' ? call.operation.response.body.body : JSON.stringify(call.operation.response.body.body, null, 2) } : null,
      status: call.status,
    })
  }

  if (definition.related.length) slides.push({ id: 'related', kind: 'related', title: 'What happens behind the API', body: `${definition.apiName} calls ${definition.related.map((entry) => entry.name).join(', ')}. You don't call ${definition.related.length === 1 ? 'it' : 'them'} directly, but validation errors from ${definition.related.length === 1 ? 'it' : 'them'} can appear in the response.`, focus: [call.id], links: definition.related.map((entry) => ({ label: entry.name, to: `/api-library?api=${encodeURIComponent(entry.apiId)}` })) })

  slides.push({
    id: 'summary',
    kind: 'summary',
    title: 'Summary',
    body: [
      `${definition.steps.length} ${definition.steps.length === 1 ? 'step' : 'steps'}: ${definition.steps.map((step, index) => `${index + 1}. ${step.apiName}`).join(', ')}.`,
      definition.executable ? 'An approved environment is available, so you can run it with Guided execution.' : `Guided execution isn't available yet: ${definition.blockers[0] || 'some information is missing'}`,
      definition.gaps.length ? `${definition.gaps.length} ${definition.gaps.length === 1 ? 'item is' : 'items are'} still missing; see the reading guide.` : '',
    ].filter(Boolean).join(' '),
    focus: definition.steps.map((step) => step.id),
    links: [],
  })
  return slides
}

/** Tutorial scenes: the same slides with a plain-text caption and a reading-time duration at 1× speed. */
export function buildScenes(definition) {
  return buildSlides(definition).map((slide) => {
    const extra = slide.outputs?.length && slide.kind !== 'prepare' ? ` The response provides ${slide.outputs.map((output) => output.path || output.name).filter(Boolean).join(', ')}.` : ''
    const caption = `${slide.title}. ${slide.body}${extra}`.replace(/\s+/g, ' ').trim()
    const words = caption.split(' ').length
    return { ...slide, caption, durationMs: Math.min(16000, Math.max(4500, words * 360)) }
  })
}
