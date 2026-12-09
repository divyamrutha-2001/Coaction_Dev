import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Minus, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '../api/client.js'
import { displayApiName } from '../lib/apiName.js'
import { DataTable, EmptyState, ErrorState, LoadingState, MetricCard, PageHeader, SearchField, SegmentedControl, StatusBadge, statusToneFor, useNarrow } from '../components/ui.jsx'

const REQUEST_STATUS = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Denied', CANCELLED: 'Cancelled' }

const tabs = [
  { value: 'Users', label: 'Users' },
  { value: 'Organizations', label: 'Organizations' },
  { value: 'Requests', label: 'Requests' },
  { value: 'Roles', label: 'Roles' },
  { value: 'Audit', label: 'Audit' },
]

const ROLE_LABELS = { ADMIN: 'Coaction Administrator', CONFIGURATOR: 'Coaction API Configurator', VIEWER: 'Coaction Employee', EXTERNAL_DEVELOPER: 'External Developer', UNASSIGNED: 'Unassigned' }
// Mirrors the server rule: the organization type decides which roles are allowed.
const ROLES_FOR = { internal: ['ADMIN', 'CONFIGURATOR', 'VIEWER'], external: ['EXTERNAL_DEVELOPER'], none: ['UNASSIGNED'] }
const NO_ORG = '__none'

const AUDIT_RESULT = {
  REQUEST_SUBMITTED: 'Pending',
  REQUEST_APPROVED: 'Approved',
  REQUEST_REJECTED: 'Denied',
  REQUEST_CANCELLED: 'Cancelled',
  GRANT_CREATED: 'Active',
  GRANT_REVOKED: 'Suspended',
  ORG_CREATED: 'Active',
  ORG_UPDATED: 'Updated',
  ORG_DEACTIVATED: 'Suspended',
  ORG_REACTIVATED: 'Active',
  DISCOVERABLE_SET: 'Updated',
  DISCOVERABLE_REMOVED: 'Suspended',
  USER_UPDATED: 'Updated',
  API_EXTERNAL_APPROVED: 'Approved',
  API_EXTERNAL_WITHDRAWN: 'Suspended',
}

export default function Access() {
  const queryClient = useQueryClient()
  const access = useQuery({ queryKey: ['access'], queryFn: api.access })
  const [tab, setTab] = useState('Users')
  const requests = useQuery({ queryKey: ['accessRequests'], queryFn: () => api.accessRequests(), retry: false })
  const audit = useQuery({ queryKey: ['auditLog'], queryFn: () => api.auditLog(), enabled: tab === 'Audit', retry: false })
  const catalog = useQuery({ queryKey: ['apis'], queryFn: api.apis })
  const users = useQuery({ queryKey: ['workbenchUsers'], queryFn: api.workbenchUsers, retry: false })
  const orgs = useQuery({ queryKey: ['organizations'], queryFn: api.organizations, retry: false })
  const [drafts, setDrafts] = useState({})
  const [selectedId, setSelectedId] = useState(null)
  const [userSearch, setUserSearch] = useState('')
  const [orgFilter, setOrgFilter] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  const narrow = useNarrow()
  const decision = useMutation({
    mutationFn: ({ id, decision: value, specId }) => {
      const draft = drafts[id] || {}
      return value === 'Approved'
        ? api.approveAccessRequest(id, { specId, comment: draft.comment })
        : api.rejectAccessRequest(id, { comment: draft.comment })
    },
    onSuccess: (_data, variables) => {
      toast.success(variables.decision === 'Approved' ? 'Request approved' : 'Request denied')
      for (const key of ['accessRequests', 'auditLog', 'organizations']) queryClient.invalidateQueries({ queryKey: [key] })
    },
    onError: (error) => toast.error(error.message || 'Unable to update the request'),
  })

  function setDraft(id, field, value) {
    setDrafts((current) => ({ ...current, [id]: { ...current[id], [field]: value } }))
  }

  const selected = users.data?.find((user) => user.id === selectedId) || null
  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape') setSelectedId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (access.isLoading || users.isLoading) return <LoadingState label="Loading user access" />
  if (access.isError) return <ErrorState title="Unable to load user access" onRetry={() => access.refetch()} />
  if (users.isError) return <ErrorState title="Unable to load users" description={users.error?.message} onRetry={() => users.refetch()} />

  const data = access.data
  const allUsers = users.data || []
  const realRequests = requests.data || []
  const pendingCount = requests.data ? realRequests.filter((request) => request.status === 'PENDING').length : data.summary.pendingRequests
  const apiNames = new Map((catalog.data || []).map((item) => [item.id, item.name]))
  const unassigned = allUsers.filter((user) => user.role === 'UNASSIGNED').length
  const term = userSearch.trim().toLowerCase()
  const shownUsers = allUsers.filter((user) => (!term || `${user.name} ${user.email}`.toLowerCase().includes(term))
    && (!orgFilter || (orgFilter === NO_ORG ? !user.organizationId : user.organizationId === orgFilter))
    && (!roleFilter || user.role === roleFilter))
  const orgLabel = (user) => user.organizationName ? `${user.organizationName}${user.organizationActive === false ? ' (inactive)' : ''}` : 'No organization'
  function manageUsersOf(orgId) {
    setOrgFilter(orgId)
    setRoleFilter('')
    setUserSearch('')
    setTab('Users')
  }
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <PageHeader eyebrow="Access governance" title="User Access" description="Manage users, external organizations, access requests, role permissions, and audit events." />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Active users" value={allUsers.filter((user) => user.isActive).length} hint="Can sign in" />
        <MetricCard label="Pending requests" value={pendingCount} hint="Waiting for a decision" tone={pendingCount ? 'warning' : 'neutral'} />
        <MetricCard label="Administrators" value={allUsers.filter((user) => user.isActive && user.role === 'ADMIN').length} hint="Active Coaction administrators" />
        <MetricCard label="Unassigned users" value={unassigned} hint="No access until assigned" tone={unassigned ? 'warning' : 'neutral'} />
      </div>
      <SegmentedControl label="Section" value={tab} onChange={setTab} options={tabs} />
      {tab === 'Users' && (
        <div className="grid gap-3">
          <div className="grid gap-3 rounded-lg border border-line bg-surface p-4 md:grid-cols-[minmax(240px,1.4fr)_repeat(2,minmax(160px,0.8fr))]">
            <SearchField id="user-search" label="Search users" value={userSearch} onChange={setUserSearch} placeholder="Name or email" />
            <label className="text-xs font-semibold text-ink-muted">Organization
              <select value={orgFilter} onChange={(event) => setOrgFilter(event.target.value)} className="mt-1 h-11 w-full rounded-lg border border-line bg-surface-muted px-3 text-sm text-ink">
                <option value="">All organizations</option>
                <option value={NO_ORG}>No organization</option>
                {(orgs.data || []).map((org) => <option key={org.id} value={org.id}>{org.name}{org.isActive ? '' : ' (inactive)'}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold text-ink-muted">Role
              <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)} className="mt-1 h-11 w-full rounded-lg border border-line bg-surface-muted px-3 text-sm text-ink">
                <option value="">All roles</option>
                {Object.entries(ROLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          {shownUsers.length === 0 ? <EmptyState title="No users match" description="Clear a filter or try a different search." /> : narrow ? (
            <div className="grid gap-2">
              {shownUsers.map((user) => (
                <article key={user.id} className="rounded-lg border border-line bg-surface p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="font-semibold">{user.name}</h2>
                      <p className="text-xs text-ink-muted">{user.email}</p>
                    </div>
                    <StatusBadge>{user.isActive ? 'Active' : 'Suspended'}</StatusBadge>
                  </div>
                  <p className="mt-2 text-sm">{orgLabel(user)} · {ROLE_LABELS[user.role] || user.role}</p>
                  <button type="button" onClick={() => setSelectedId(user.id)} className="mt-3 rounded-md border px-3 py-1.5 text-sm font-semibold">Manage</button>
                </article>
              ))}
            </div>
          ) : (
            <DataTable
              rows={shownUsers}
              getRowKey={(user) => user.id}
              columns={[
                { key: 'name', header: 'Name', render: (user) => <div><div className="font-semibold">{user.name}</div><div className="text-xs text-ink-muted">{user.email}</div></div> },
                { key: 'org', header: 'Organization', render: orgLabel },
                { key: 'role', header: 'Role', render: (user) => ROLE_LABELS[user.role] || user.role },
                { key: 'status', header: 'Status', render: (user) => <StatusBadge>{user.isActive ? 'Active' : 'Suspended'}</StatusBadge> },
                { key: 'last', header: 'Last sign-in', render: (user) => user.lastSignIn ? new Date(user.lastSignIn).toLocaleDateString() : '—' },
                { key: 'action', header: 'Action', render: (user) => <button type="button" onClick={() => setSelectedId(user.id)} className="rounded-md border px-3 py-1 text-sm font-semibold">Manage</button> },
              ]}
            />
          )}
        </div>
      )}
      {tab === 'Organizations' && <Organizations orgs={orgs} catalog={catalog.data || []} onManageUsers={manageUsersOf} />}
      {tab === 'Requests' && (
        <div className="grid gap-3">
          {requests.isError && <ErrorState title="Unable to load access requests" description={requests.error?.message} onRetry={() => requests.refetch()} />}
          {requests.data && realRequests.length === 0 && <EmptyState title="No access requests" description="External developers' API access requests will appear here." />}
          {realRequests.map((request) => {
            const pending = decision.isPending && decision.variables?.id === request.id
            const draft = drafts[request.id] || {}
            const specId = draft.specId ?? request.specId ?? ''
            const isPending = request.status === 'PENDING'
            return (
              <article key={request.id} className="rounded-lg border border-line bg-surface p-4 text-sm">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="font-bold">{request.requestedBy} · {request.integrationName}</div>
                    <div className="text-ink-muted">{request.justification}</div>
                    <div className="mt-1 text-xs text-ink-muted">
                      {request.organizationId} · {new Date(request.requestedAt).toLocaleString()}
                      {request.grantedSpecId && ` · Granted: ${apiNames.get(request.grantedSpecId) || request.grantedSpecId}`}
                      {request.reviewedBy && ` · Reviewed by ${request.reviewedBy}`}
                    </div>
                    {request.decisionComment && <div className="mt-1 text-xs text-ink-muted">“{request.decisionComment}”</div>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={statusToneFor(REQUEST_STATUS[request.status])}>{REQUEST_STATUS[request.status] || request.status}</StatusBadge>
                    {isPending && (
                      <>
                        <select aria-label="API to grant" value={specId} onChange={(event) => setDraft(request.id, 'specId', event.target.value)} className="h-8 rounded-md border border-line bg-surface px-2">
                          <option value="">Select API to grant…</option>
                          {(catalog.data || []).map((item) => <option key={item.id} value={item.id}>{displayApiName(item.name)}</option>)}
                        </select>
                        <input aria-label="Decision comment" value={draft.comment || ''} onChange={(event) => setDraft(request.id, 'comment', event.target.value)} placeholder="Comment (required to deny)" className="h-8 w-48 rounded-md border border-line bg-surface px-2" />
                        <button type="button" disabled={pending || !specId} onClick={() => decision.mutate({ id: request.id, decision: 'Approved', specId })} className="rounded-md bg-navy px-3 py-1.5 text-white disabled:opacity-60">{pending ? 'Saving…' : 'Approve'}</button>
                        <button type="button" disabled={pending || !draft.comment?.trim()} onClick={() => decision.mutate({ id: request.id, decision: 'Denied' })} className="rounded-md border px-3 py-1.5 disabled:opacity-60">Deny</button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}
      {tab === 'Roles' && (
        <DataTable
          minWidth="720px"
          rows={data.roles}
          getRowKey={(role) => role.role}
          columns={[
            { key: 'role', header: 'Role', render: (role) => <span className="font-semibold">{role.role}</span> },
            { key: 'docs', header: 'Docs', render: (role) => <Permission value={role.docs} /> },
            { key: 'tryIt', header: 'Try It', render: (role) => <Permission value={role.tryIt} /> },
            { key: 'publish', header: 'Publish', render: (role) => <Permission value={role.publish} /> },
            { key: 'approve', header: 'Approve', render: (role) => <Permission value={role.approve} /> },
            { key: 'admin', header: 'Admin', render: (role) => <Permission value={role.admin} /> },
          ]}
        />
      )}
      {tab === 'Audit' && (
        audit.isError ? <ErrorState title="Unable to load the audit log" description={audit.error?.message} onRetry={() => audit.refetch()} />
          : audit.isLoading ? <LoadingState label="Loading audit log" />
          : (
        <DataTable
          rows={audit.data || []}
          getRowKey={(event) => event.id}
          empty={<EmptyState title="No audit events yet" />}
          columns={[
            { key: 'when', header: 'When', render: (event) => new Date(event.occurred_at).toLocaleString() },
            { key: 'actor', header: 'Actor', render: (event) => event.actor_email },
            { key: 'action', header: 'Action', render: (event) => event.action.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) },
            { key: 'target', header: 'Target', render: (event) => [event.organization_id, event.target_type === 'api' ? apiNames.get(event.target_id) || event.target_id : event.target_type === 'access_request' ? `request #${event.target_id}` : event.target_type === 'user' ? event.details?.email || `user #${event.target_id}` : event.target_type === 'organization' ? null : event.target_id].filter(Boolean).join(' · ') },
            { key: 'result', header: 'Result', render: (event) => <StatusBadge tone={statusToneFor(AUDIT_RESULT[event.action])}>{AUDIT_RESULT[event.action] || event.action}</StatusBadge> },
          ]}
        />
          )
      )}
      {selected && (
        <SidePanel title={selected.name} subtitle={selected.email} onClose={() => setSelectedId(null)}>
          <UserForm key={selected.id} user={selected} orgs={orgs.data || []} onDone={() => setSelectedId(null)} />
        </SidePanel>
      )}
    </div>
  )
}

function SidePanel({ title, subtitle, onClose, children }) {
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40">
      <button type="button" className="absolute inset-0 cursor-default" aria-label="Close panel" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-labelledby="side-panel-title" className="relative h-full w-full max-w-xl overflow-y-auto bg-surface p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="side-panel-title" className="text-2xl font-bold">{title}</h2>
            {subtitle && <p className="text-sm text-ink-muted">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="rounded-md border px-3 py-1 text-sm font-semibold">Close</button>
        </div>
        <div className="mt-5">{children}</div>
      </aside>
    </div>
  )
}

function UserForm({ user, orgs, onDone }) {
  const queryClient = useQueryClient()
  const [organizationId, setOrganizationId] = useState(user.organizationId || '')
  const [role, setRole] = useState(user.role)
  const [isActive, setIsActive] = useState(user.isActive)
  const orgType = orgs.find((org) => org.id === organizationId)?.type || 'none'
  const roles = ROLES_FOR[orgType]
  const save = useMutation({
    mutationFn: () => api.updateWorkbenchUser(user.id, { organizationId: organizationId || null, role, isActive }),
    onSuccess: () => {
      toast.success('User updated')
      for (const key of ['workbenchUsers', 'organizations', 'auditLog']) queryClient.invalidateQueries({ queryKey: [key] })
      onDone()
    },
    onError: (error) => toast.error(error.message || 'Unable to update the user'),
  })
  function changeOrg(value) {
    setOrganizationId(value)
    const allowed = ROLES_FOR[orgs.find((org) => org.id === value)?.type || 'none']
    if (!allowed.includes(role)) setRole(allowed[allowed.length - 1])
  }
  const field = 'mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal'
  return (
    <form className="grid gap-4 text-sm" onSubmit={(event) => { event.preventDefault(); save.mutate() }}>
      <label className="font-semibold">Organization
        <select value={organizationId} onChange={(event) => changeOrg(event.target.value)} className={field}>
          <option value="">No organization (no access)</option>
          {orgs.map((org) => <option key={org.id} value={org.id}>{org.name}{org.type === 'internal' ? ' (Coaction)' : ''}{org.isActive ? '' : ' (inactive)'}</option>)}
        </select>
      </label>
      <label className="font-semibold">Role
        <select value={role} onChange={(event) => setRole(event.target.value)} className={field}>
          {roles.map((value) => <option key={value} value={value}>{ROLE_LABELS[value]}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 font-semibold">
        <input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} className="h-4 w-4" />
        Active (can sign in)
      </label>
      <p className="text-xs text-ink-muted">External organization users can only be External Developers. The last active Coaction administrator can't be changed or deactivated.</p>
      <button type="submit" disabled={save.isPending} className="justify-self-start rounded-md bg-navy px-4 py-2 font-semibold text-white disabled:opacity-60">{save.isPending ? 'Saving…' : 'Save changes'}</button>
    </form>
  )
}

function Organizations({ orgs, catalog, onManageUsers }) {
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [panel, setPanel] = useState(null)
  const refresh = () => { for (const key of ['organizations', 'auditLog', 'workbenchUsers']) queryClient.invalidateQueries({ queryKey: [key] }) }
  const create = useMutation({
    mutationFn: () => api.createOrganization(name),
    onSuccess: () => { toast.success('Organization created'); setName(''); setCreating(false); refresh() },
    onError: (error) => toast.error(error.message || 'Unable to create the organization'),
  })
  const deactivate = useMutation({
    mutationFn: (orgId) => api.deactivateOrganization(orgId),
    onSuccess: () => { toast.success('Organization deactivated; its users lost access immediately'); refresh() },
    onError: (error) => toast.error(error.message || 'Unable to deactivate the organization'),
  })
  if (orgs.isLoading) return <LoadingState label="Loading organizations" />
  if (orgs.isError) return <ErrorState title="Unable to load organizations" description={orgs.error?.message} onRetry={() => orgs.refetch()} />
  const external = (orgs.data || []).filter((org) => org.type === 'external')
  const current = panel && external.find((org) => org.id === panel.orgId)
  const action = 'rounded-md border px-2.5 py-1 text-xs font-semibold disabled:opacity-60'

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-2">
        {creating ? (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); create.mutate() }}>
            <label className="text-sm font-semibold">Organization name
              <input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required autoFocus className="mt-1 block h-9 w-64 rounded-md border border-line bg-surface px-3 font-normal" />
            </label>
            <button type="submit" disabled={create.isPending} className="h-9 rounded-md bg-navy px-3 text-sm font-semibold text-white disabled:opacity-60">{create.isPending ? 'Creating…' : 'Create'}</button>
            <button type="button" onClick={() => { setCreating(false); setName('') }} className="h-9 rounded-md border px-3 text-sm font-semibold">Cancel</button>
          </form>
        ) : (
          <button type="button" onClick={() => setCreating(true)} className="rounded-md bg-navy px-3 py-2 text-sm font-semibold text-white">Create organization</button>
        )}
      </div>
      <DataTable
        minWidth="900px"
        rows={external}
        getRowKey={(org) => org.id}
        empty={<EmptyState title="No external organizations" description="Create an organization to share APIs with a client." />}
        columns={[
          { key: 'name', header: 'Organization', render: (org) => <div><div className="font-semibold">{org.name}</div><div className="text-xs text-ink-muted">{org.id}</div></div> },
          { key: 'users', header: 'Users', render: (org) => `${org.activeUserCount} / ${org.userCount}` },
          { key: 'listed', header: 'Discoverable', render: (org) => org.discoverable.filter((row) => !org.grants.some((grant) => grant.spec_id === row.spec_id)).length },
          { key: 'granted', header: 'Approved', render: (org) => org.grants.length },
          { key: 'pending', header: 'Pending', render: (org) => org.pendingRequests },
          { key: 'status', header: 'Status', render: (org) => <StatusBadge>{org.isActive ? 'Active' : 'Suspended'}</StatusBadge> },
          {
            key: 'actions',
            header: 'Actions',
            render: (org) => (
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={action} onClick={() => onManageUsers(org.id)}>Manage users</button>
                <button type="button" className={action} onClick={() => setPanel({ mode: 'apis', orgId: org.id })}>Manage API access</button>
                <button type="button" className={action} onClick={() => setPanel({ mode: 'edit', orgId: org.id })}>Edit</button>
                {org.isActive ? (
                  <button type="button" className={action} disabled={deactivate.isPending} onClick={() => window.confirm(`Deactivate ${org.name}? Its ${org.activeUserCount} active users lose access immediately, including open sessions. Grants and history are kept.`) && deactivate.mutate(org.id)}>Deactivate</button>
                ) : (
                  <button type="button" className={action} onClick={() => setPanel({ mode: 'reactivate', orgId: org.id })}>Review &amp; reactivate</button>
                )}
              </div>
            ),
          },
        ]}
      />
      {current && (
        <SidePanel title={current.name} subtitle={{ apis: 'Manage API access', edit: 'Edit organization', reactivate: 'Review before reactivating' }[panel.mode]} onClose={() => setPanel(null)}>
          {panel.mode === 'edit' && <RenameOrg org={current} onDone={() => { setPanel(null); refresh() }} />}
          {panel.mode === 'reactivate' && <ReactivateOrg org={current} catalog={catalog} onDone={() => { setPanel(null); refresh() }} />}
          {panel.mode === 'apis' && <OrgApis org={current} catalog={catalog} onChanged={refresh} />}
        </SidePanel>
      )}
    </div>
  )
}

function RenameOrg({ org, onDone }) {
  const [name, setName] = useState(org.name)
  const save = useMutation({
    mutationFn: () => api.renameOrganization(org.id, name),
    onSuccess: () => { toast.success('Organization updated'); onDone() },
    onError: (error) => toast.error(error.message || 'Unable to update the organization'),
  })
  return (
    <form className="grid gap-3 text-sm" onSubmit={(event) => { event.preventDefault(); save.mutate() }}>
      <label className="font-semibold">Organization name
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required className="mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal" />
      </label>
      <p className="text-xs text-ink-muted">The organization ID ({org.id}) doesn't change.</p>
      <button type="submit" disabled={save.isPending} className="justify-self-start rounded-md bg-navy px-4 py-2 font-semibold text-white disabled:opacity-60">{save.isPending ? 'Saving…' : 'Save'}</button>
    </form>
  )
}

// Reactivation restores existing users and grants, so the admin sees exactly what comes back before confirming.
function ReactivateOrg({ org, catalog, onDone }) {
  const users = useQuery({ queryKey: ['workbenchUsers'], queryFn: api.workbenchUsers })
  const names = new Map(catalog.map((item) => [item.id, item.name]))
  const members = (users.data || []).filter((user) => user.organizationId === org.id && user.isActive)
  const confirm = useMutation({
    mutationFn: () => api.reactivateOrganization(org.id),
    onSuccess: () => { toast.success('Organization reactivated'); onDone() },
    onError: (error) => toast.error(error.message || 'Unable to reactivate the organization'),
  })
  return (
    <div className="grid gap-4 text-sm">
      <p>Reactivating restores access for these users to these APIs. Revoke grants or deactivate users first if anything should not come back.</p>
      <section>
        <h3 className="font-semibold">Users regaining access ({members.length})</h3>
        <ul className="mt-1 list-disc pl-5 text-ink-muted">{members.length ? members.map((user) => <li key={user.id}>{user.name} · {user.email}</li>) : <li>None</li>}</ul>
      </section>
      <section>
        <h3 className="font-semibold">Approved APIs ({org.grants.length})</h3>
        <ul className="mt-1 list-disc pl-5 text-ink-muted">{org.grants.length ? org.grants.map((grant) => <li key={grant.spec_id}>{names.get(grant.spec_id) || grant.spec_id}</li>) : <li>None</li>}</ul>
      </section>
      <section>
        <h3 className="font-semibold">Discoverable APIs ({org.discoverable.length})</h3>
        <ul className="mt-1 list-disc pl-5 text-ink-muted">{org.discoverable.length ? org.discoverable.map((row) => <li key={row.spec_id}>{row.public_name}</li>) : <li>None</li>}</ul>
      </section>
      <button type="button" disabled={confirm.isPending || users.isLoading} onClick={() => confirm.mutate()} className="justify-self-start rounded-md bg-navy px-4 py-2 font-semibold text-white disabled:opacity-60">{confirm.isPending ? 'Reactivating…' : 'I reviewed this — reactivate'}</button>
    </div>
  )
}

const API_STATE_LABELS = { internal: 'Internal only', discoverable: 'Discoverable', granted: 'Access granted' }

function OrgApis({ org, catalog, onChanged }) {
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const rows = catalog.filter((item) => !term || item.name.toLowerCase().includes(term))
  return (
    <div className="grid gap-3">
      <p className="text-sm text-ink-muted">Internal only: hidden from {org.name}. Discoverable: only the public name and summary below are shown, with Request Access. Access granted: approved documentation is available.</p>
      <SearchField id="org-api-search" label="Search APIs" value={search} onChange={setSearch} placeholder="API name" />
      {rows.map((item) => <OrgApiRow key={item.id} org={org} item={item} onChanged={onChanged} />)}
    </div>
  )
}

function OrgApiRow({ org, item, onChanged }) {
  const listed = org.discoverable.find((row) => row.spec_id === item.id)
  const current = org.grants.some((grant) => grant.spec_id === item.id) ? 'granted' : listed ? 'discoverable' : 'internal'
  const draft = item.discovery?.kind === 'draft' && !item.discovery?.externalApproval
  const [state, setState] = useState(current)
  const [publicName, setPublicName] = useState(listed?.public_name || item.name)
  const [publicSummary, setPublicSummary] = useState(listed?.public_summary || '')
  useEffect(() => setState(current), [current])
  const dirty = state !== current || (state === 'discoverable' && (publicName !== (listed?.public_name || item.name) || publicSummary !== (listed?.public_summary || '')))
  const save = useMutation({
    mutationFn: () => api.setOrganizationApi(org.id, item.id, { state, publicName, publicSummary }),
    onSuccess: () => { toast.success(`${displayApiName(item.name)}: ${API_STATE_LABELS[state]}`); onChanged() },
    onError: (error) => toast.error(error.message || 'Unable to update API access'),
  })
  const field = 'mt-1 w-full rounded-md border border-line bg-surface px-2 font-normal'
  return (
    <article className="rounded-lg border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold">{displayApiName(item.name)}</div>
          {draft && <div className="text-xs text-ink-muted">Generated from source — external access needs a reviewed contract.</div>}
        </div>
        <select aria-label={`Visibility of ${displayApiName(item.name)} for ${org.name}`} value={state} disabled={draft} onChange={(event) => setState(event.target.value)} className="h-8 rounded-md border border-line bg-surface px-2 disabled:opacity-60">
          {Object.entries(API_STATE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {state === 'discoverable' && (
        <div className="mt-3 grid gap-2">
          <label className="text-xs font-semibold">Public name
            <input value={publicName} onChange={(event) => setPublicName(event.target.value)} maxLength={120} className={`${field} h-8`} />
          </label>
          <label className="text-xs font-semibold">Public summary (shown to {org.name})
            <textarea value={publicSummary} onChange={(event) => setPublicSummary(event.target.value)} maxLength={500} rows={2} className={`${field} py-1`} />
          </label>
        </div>
      )}
      {dirty && (
        <div className="mt-2 flex gap-2">
          <button type="button" disabled={save.isPending || (state === 'discoverable' && !publicName.trim())} onClick={() => save.mutate()} className="rounded-md bg-navy px-3 py-1 text-xs font-semibold text-white disabled:opacity-60">{save.isPending ? 'Saving…' : 'Save'}</button>
          <button type="button" onClick={() => { setState(current); setPublicName(listed?.public_name || item.name); setPublicSummary(listed?.public_summary || '') }} className="rounded-md border px-3 py-1 text-xs font-semibold">Undo</button>
        </div>
      )}
    </article>
  )
}

function Permission({ value }) {
  const text = String(value)
  const normalized = text.toLowerCase()
  if (normalized === 'yes') return <span className="inline-flex items-center gap-1 text-teal-900"><Check className="h-4 w-4" aria-hidden="true" /> Yes</span>
  if (normalized === 'no') return <span className="inline-flex items-center gap-1 text-red-900"><X className="h-4 w-4" aria-hidden="true" /> No</span>
  return <span className="inline-flex items-center gap-1 text-amber-950"><Minus className="h-4 w-4" aria-hidden="true" /> {text}</span>
}
