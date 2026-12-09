// Shared renderer for the dashboard design mockups (static sample data, no network calls).
(function () {
  const css = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:#eef1f5;font-family:'Segoe UI',Inter,system-ui,sans-serif;color:#122033}
.stage{position:fixed;inset:0;display:flex;justify-content:center;align-items:flex-start}
.canvas{flex:none;width:1440px;height:860px;padding:14px;display:grid;gap:10px;transform-origin:top center}
.card{background:#fff;border:1px solid #dde3ea;border-radius:10px;padding:14px 16px;box-shadow:0 1px 2px rgba(18,32,51,.05);display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden}
.new{outline:2px dashed #22b8cf;outline-offset:-2px}
.tag{font-size:9px;background:#22b8cf;color:#fff;padding:1px 5px;border-radius:4px;margin-left:6px;font-weight:700;letter-spacing:.06em;vertical-align:2px}
.h{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}
.h b{font-size:15px;font-weight:800;white-space:nowrap}
.muted{color:#5b6b7f;font-size:12px}
.link{color:#1a3a52;font-weight:700;font-size:12px;white-space:nowrap}
.grid{display:grid;gap:10px;min-height:0;min-width:0}
.badge{display:inline-block;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;white-space:nowrap;line-height:16px}
.ba{background:#fff4dc;color:#8a5a00}.bg{background:#e3f6ec;color:#0f6b3d}.bn{background:#eef1f4;color:#33465a}
.bar{height:8px;background:#e8edf2;border-radius:6px;overflow:hidden;margin-top:6px}.bar>i{display:block;height:100%;border-radius:6px}
.kpi{justify-content:space-between}.kpi .l{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#5b6b7f;white-space:nowrap}
.kpi .v{font-size:30px;font-weight:900;line-height:1.1;margin:4px 0 2px}.kpi .d{color:#5b6b7f;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.list{display:flex;flex-direction:column;flex:1;justify-content:space-around}
.li{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #eef1f4;font-size:13px}.li:last-child{border:0}
.cnt{display:inline-block;min-width:28px;text-align:center;border-radius:12px;padding:1px 8px;font-weight:800;font-size:12px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;vertical-align:1px;flex:none}
table{width:100%;border-collapse:collapse;font-size:12.5px;table-layout:fixed}
th{font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:#5b6b7f;text-align:left;padding:6px 8px;border-bottom:1px solid #dde3ea;white-space:nowrap}
td{padding:8px;border-bottom:1px solid #eef1f4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.foot{margin-top:auto;padding-top:8px;color:#5b6b7f;font-size:11.5px}
.chart{flex:1;min-height:0;width:100%;display:block}
.legend{display:flex;gap:14px;font-size:11.5px;color:#5b6b7f;margin-top:6px}
.chip{display:inline-block;border-radius:6px;padding:3px 9px;font-size:11px;font-weight:700;letter-spacing:.14em;background:#2b3440;color:#fff}
.design{display:inline-block;border-radius:6px;padding:3px 9px;font-size:11px;font-weight:700;background:#e0f7fa;color:#0e7490;margin-left:8px}
.navy{background:#1a3a52;color:#fff;border-radius:10px;padding:10px 14px}`

  const N = (title, isNew) => (isNew ? `${title}<span class="tag">NEW</span>` : title)
  const head = (title, isNew, right = '') => `<div class="h"><b>${N(title, isNew)}</b>${right}</div>`
  const grid = (cols, ...parts) => `<section class="grid" style="grid-template-columns:${cols}">${parts.join('')}</section>`

  const hero = (slim, label) => `<section class="card" style="flex-direction:row;align-items:center;gap:16px;padding:${slim ? '12px 16px' : '14px 16px'}">
    <div style="flex:1;min-width:0"><span class="chip">CONTROL TOWER</span><span class="design">${label}</span>
      <h1 style="margin:${slim ? '6px 0 2px' : '8px 0 4px'};font-size:${slim ? 22 : 26}px">API Developer Workbench</h1>
      <p class="muted" style="margin:0;font-size:13px">One place to browse the catalog, review discovered APIs and trace a policy across services.</p></div>
    ${slim ? '' : `<div class="navy" style="width:320px;flex:none"><div style="display:flex;justify-content:space-between;align-items:baseline"><b style="font-size:13px">Published APIs</b><b style="font-size:22px">15<span style="opacity:.6;font-size:14px">/16</span></b></div>
      <div class="bar" style="background:#ffffff22"><i style="width:94%;background:linear-gradient(90deg,#67e8f9,#6ee7b7)"></i></div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);text-align:center;margin-top:8px;font-size:11px"><div><b style="font-size:15px">94%</b><br>Published</div><div><b style="font-size:15px;color:#fcd34d">1</b><br>Draft</div><div><b style="font-size:15px">0</b><br>Deprecated</div></div></div>`}
  </section>`

  const spark = '<svg viewBox="0 0 120 24" preserveAspectRatio="none" style="width:100%;height:22px"><polyline fill="none" stroke="#06b6d4" stroke-width="2" vector-effect="non-scaling-stroke" points="0,19 12,17 24,20 36,8 48,16 60,14 72,3 84,15 96,12 108,17 120,10"/></svg>'
  const kpi = (label, value, detail, isNew, extra = '') => `<article class="card kpi ${isNew ? 'new' : ''}"><span class="l">${N(label, isNew)}</span><span class="v">${value}</span><span class="d">${detail}</span>${extra}</article>`
  const kpis4 = grid('repeat(4,1fr)', kpi('Catalog', 16, '15 published'), kpi('Needs action', 3, '1 draft · 0 access · 2 warnings'), kpi('Consumers', 42, '9 of 16 APIs called'), kpi('Peak calls', '1,284', 'Nov 12', false, spark))
  const kpis5 = grid('repeat(5,1fr)', kpi('Total APIs', 16, 'Across 6 domains'), kpi('Published', 15, '94% ready to integrate'), kpi('Connected repos', 2, 'Azure DevOps', true), kpi('Needs review', 3, '1 draft · 2 warnings', true), kpi('Peak calls', '1,284', 'Nov 12', false, spark))

  const docReady = `<article class="card new">${head('Documentation readiness', true, '<span class="muted">16 APIs</span>')}<div class="list">${[
    ['Official OpenAPI', 15, '#0f766e', 94], ['Source-derived draft', 1, '#f59e0b', 6], ['Missing specification', 0, '#64748b', 0],
  ].map(([label, count, color, pct]) => `<div style="font-size:13px"><div style="display:flex;justify-content:space-between"><span>${label}</span><span><b>${count}</b> <span class="muted">${pct}%</span></span></div><div class="bar"><i style="width:${pct}%;background:${color}"></i></div></div>`).join('')}</div></article>`

  const action = `<article class="card new">${head('Action center', true, '<span class="link">View all →</span>')}<div class="list">${[
    ['Draft APIs to review', 1, 'ba'], ['Pending access requests', 0, 'bn'], ['Repositories needing review', 1, 'ba'], ['Discovery warnings', 2, 'ba'],
  ].map(([label, count, tone]) => `<div class="li"><span>${label}</span><span><span class="cnt badge ${tone}">${count}</span> <span class="muted">›</span></span></div>`).join('')}</div></article>`

  const donut = `<article class="card new">${head('Catalog health', true)}<div style="display:flex;gap:18px;align-items:center;flex:1">
    <svg width="118" height="118" viewBox="0 0 42 42" style="flex:none"><circle cx="21" cy="21" r="15.9" fill="none" stroke="#e8edf2" stroke-width="5"/><circle cx="21" cy="21" r="15.9" fill="none" stroke="#0f766e" stroke-width="5" stroke-dasharray="94 6" transform="rotate(-90 21 21)"/><circle cx="21" cy="21" r="15.9" fill="none" stroke="#f59e0b" stroke-width="5" stroke-dasharray="6 94" stroke-dashoffset="-94" transform="rotate(-90 21 21)"/><text x="21" y="21.5" text-anchor="middle" font-size="7.5" font-weight="900" fill="#122033">94%</text><text x="21" y="27" text-anchor="middle" font-size="3.2" fill="#5b6b7f">Published</text></svg>
    <div style="flex:1">${[['#0f766e', 'Published', 15], ['#f59e0b', 'Draft', 1], ['#94a3b8', 'Deprecated', 0]].map(([color, label, value]) => `<div class="li"><span><i class="dot" style="background:${color}"></i>${label}</span><b>${value}</b></div>`).join('')}</div></div></article>`

  const traffic = `<article class="card">${head('Traffic quality', false, '<span class="muted">Last 30 days</span>')}
    <svg class="chart" viewBox="0 0 600 200" preserveAspectRatio="none">${[40, 90, 140].map((y) => `<line x1="0" x2="600" y1="${y}" y2="${y}" stroke="#eef1f4"/>`).join('')}
      <polyline fill="none" stroke="#1a3a52" stroke-width="2.5" vector-effect="non-scaling-stroke" points="0,150 50,130 100,140 150,100 200,120 250,80 300,110 350,70 400,95 450,60 500,90 550,75 600,100"/>
      <polyline fill="none" stroke="#f59e0b" stroke-width="2" stroke-dasharray="5 5" vector-effect="non-scaling-stroke" points="0,185 100,180 200,188 300,175 400,182 500,178 600,184"/></svg>
    <div class="legend"><span><i class="dot" style="background:#1a3a52"></i>Successful calls</span><span><i class="dot" style="background:#f59e0b"></i>Errors</span></div></article>`

  const demand = `<article class="card">${head('Consumer demand', false, '<span class="muted">Top owners</span>')}<div class="list">${[
    ['Underwriting', 88, '512'], ['Claims', 64, '371'], ['Policy Admin', 47, '268'], ['Risk', 30, '174'], ['Actuarial', 18, '103'],
  ].map(([label, pct, calls]) => `<div style="font-size:12px"><div style="display:flex;justify-content:space-between"><span>${label}</span><span class="muted">${calls}</span></div><div class="bar" style="margin-top:3px;height:7px"><i style="width:${pct}%;background:#1a3a52"></i></div></div>`).join('')}</div></article>`

  const recent = (compact) => `<article class="card new">${head('Recently discovered APIs', true, '<span class="link">View library →</span>')}
    <table><colgroup><col style="width:${compact ? 38 : 30}%"><col><col style="width:${compact ? 14 : 11}%"><col style="width:${compact ? 16 : 13}%">${compact ? '' : '<col style="width:20%">'}</colgroup>
    <tr><th>API</th><th>Repository</th><th>Endpoints</th><th>Status</th>${compact ? '' : '<th>Discovered</th>'}</tr>
    <tr><td><b style="color:#1a3a52">&lt;/&gt; Coaction.BookingApi</b></td><td>BookingAPI</td><td>6</td><td><span class="badge ba">Draft</span></td>${compact ? '' : '<td class="muted">Nov 17, 11:35 AM</td>'}</tr></table>
    <div class="foot">Latest APIs created or updated by repository discovery.</div></article>`

  const repoTable = (withFoot) => `<article class="card new">${head('Repository activity', true, '<span class="link">Configuration →</span>')}
    <table><colgroup><col style="width:26%"><col><col style="width:8%"><col style="width:20%"><col style="width:17%"></colgroup>
    <tr><th>Repository</th><th>Discovery result</th><th>APIs</th><th>Last check</th><th>Status</th></tr>
    <tr><td><i class="dot" style="background:#10b981"></i><b>BookingAPI</b></td><td>1 API · 6 endpoints</td><td>1</td><td class="muted">Nov 17 · @4bc271c</td><td><span class="badge bg">Up to date</span></td></tr>
    <tr><td><i class="dot" style="background:#f59e0b"></i><b>Binding Authority API</b></td><td>Archived spec skipped</td><td>0</td><td class="muted">Nov 16 · @fef935e</td><td><span class="badge ba">Review required</span></td></tr></table>
    ${withFoot ? '<div class="foot">Discovery runs automatically when a repository is connected or synced.</div>' : ''}</article>`

  const repoCompact = `<article class="card new">${head('Repository activity', true, '<span class="link">Configure →</span>')}<div class="list" style="justify-content:flex-start">${[
    ['#10b981', 'BookingAPI', '1 API · 6 endpoints · OpenAPI draft', 'Nov 17 · @4bc271c', 'bg', 'Up to date'],
    ['#f59e0b', 'Binding Authority API', 'Archived specification skipped', 'Nov 16 · @fef935e', 'ba', 'Review'],
  ].map(([color, name, result, when, tone, status]) => `<div class="li" style="align-items:flex-start;padding:10px 0"><div style="min-width:0"><b><i class="dot" style="background:${color}"></i>${name}</b><div class="muted" style="margin-top:3px">${result}</div><div class="muted">${when}</div></div><span class="badge ${tone}">${status}</span></div>`).join('')}</div>
    <div class="foot">2 connected repositories · Azure DevOps</div></article>`

  const designs = {
    A: { rows: 'auto auto 1.04fr 1.06fr 0.9fr', html: () => hero(false, 'Design A · Extended control tower') + kpis4 + grid('1fr 1fr', docReady, action) + grid('1.6fr 1fr', traffic, demand) + grid('1fr 1.15fr', recent(true), repoTable(false)) },
    B: { rows: 'auto auto 1fr 1.1fr 0.9fr', html: () => hero(true, 'Design B · Health first') + kpis5 + grid('1fr 1fr 1fr', donut, docReady, action) + grid('1.6fr 1fr', traffic, demand) + grid('1fr 1.15fr', recent(true), repoTable(false)) },
    C: {
      rows: 'auto 1fr',
      html: () => hero(false, 'Design C · Main column + action rail') + `<section class="grid" style="grid-template-columns:minmax(0,1fr) 380px">
        <div class="grid" style="grid-template-rows:auto 1.2fr 1fr">${kpis4}${traffic}${grid('1fr 1.5fr', demand, recent(false))}</div>
        <div class="grid" style="grid-template-rows:auto auto 1fr">${action}${docReady}${repoCompact}</div></section>`,
    },
  }

  const design = designs[document.body.dataset.design] || designs.A
  document.head.insertAdjacentHTML('beforeend', `<style>${css}</style>`)
  document.body.innerHTML = `<div class="stage"><main class="canvas" style="grid-template-rows:${design.rows}">${design.html()}</main></div>`
  const canvas = document.querySelector('.canvas')
  // Scales the fixed 1440x860 canvas to the window so the whole dashboard is visible without scrolling.
  const fit = () => { canvas.style.transform = `scale(${Math.min(window.innerWidth / 1440, window.innerHeight / 860)})` }
  window.addEventListener('resize', fit)
  fit()
})()
