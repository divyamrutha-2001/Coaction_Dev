import { useMemo } from 'react'
import SwaggerUI from 'swagger-ui-react'
import 'swagger-ui-react/swagger-ui.css'
import { getToken } from '../lib/auth/token.js'
import { displayApiName } from '../lib/apiName.js'

// ASP.NET API versioning treats "1" and "1.0" as the same version; gateways often route only the short form.
function withShortVersions(spec) {
  if (!spec?.paths) return spec
  const paths = {}
  for (const [path, item] of Object.entries(spec.paths)) {
    paths[path] = Object.fromEntries(Object.entries(item).map(([method, op]) => [method, !Array.isArray(op?.parameters) ? op : {
      ...op,
      parameters: op.parameters.map((param) => {
        const values = param?.in === 'path' && param.schema?.enum
        if (!values || !values.some((value) => /^\d+\.0$/.test(value))) return param
        const expanded = [...new Set(values.flatMap((value) => (/^\d+\.0$/.test(value) ? [value.slice(0, -2), value] : [value])))]
        return { ...param, schema: { ...param.schema, enum: expanded } }
      }),
    }]))
  }
  return { ...spec, paths }
}

// Each approved environment becomes a server in Swagger's selector, pointing at the Workbench proxy (/api/try/<api>/<environment>).
// Without one, a placeholder server explains why; the server refuses those calls. Any other destination is redirected to a denied path.
export default function SwaggerPreview({ spec, specId = null, environments = [], unavailableReason = '' }) {
  const origin = window.location.origin
  const tryBase = specId ? `${origin}/api/try/${encodeURIComponent(specId)}/` : null
  const executable = Boolean(tryBase)
  const shown = useMemo(() => {
    const titled = spec?.info?.title ? { ...spec, info: { ...spec.info, title: displayApiName(spec.info.title) } } : spec
    if (!tryBase) return titled
    const servers = environments.length
      ? environments.map((env) => ({ url: `${tryBase}${encodeURIComponent(env.id)}`, description: `${env.name} (via the Workbench; calls are logged)` }))
      : [{ url: `${tryBase}unavailable`, description: `Try it out unavailable — ${unavailableReason || 'no approved environment'}` }]
    return { ...withShortVersions(titled), servers }
  }, [spec, environments, tryBase, unavailableReason])
  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border border-line bg-white p-2 text-slate-900">
      <SwaggerUI
        spec={shown}
        supportedSubmitMethods={executable ? ['get', 'post', 'put', 'patch', 'delete'] : []}
        tryItOutEnabled={false}
        validatorUrl={null}
        docExpansion="list"
        defaultModelsExpandDepth={0}
        requestInterceptor={(request) => {
          const url = String(request.url || '')
          if (executable && url.startsWith(tryBase)) {
            // The API's own token (from Authorize) travels separately; Authorization carries the Workbench session.
            const apiAuth = request.headers.Authorization || request.headers.authorization
            delete request.headers.authorization
            if (apiAuth) request.headers['X-Api-Authorization'] = apiAuth
            const session = getToken()
            if (session) request.headers.Authorization = `Bearer ${session}`
            return request
          }
          if (!url.startsWith(origin)) request.url = `${origin}/api/blocked`
          return request
        }}
      />
    </div>
  )
}
