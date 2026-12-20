
  const $ = (id) => document.getElementById(id);
  let data = null;
  let tab = 'today';
  let edge = 'right';
  let drag = null;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  function prettyDate(ymd) {
    if (!ymd) return '';
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
  }

  async function refresh() { data = await window.taskAPI.get(); render(); }

  async function act(action, payload) {
    const next = await window.taskAPI.action(action, payload);
    if (next) { data = next; render(); }
  }

  const rulesOpen = () => !(data && data.settings && data.settings.rulesOpen === false);
  const mainOpen  = () => !(data && data.settings && data.settings.mainOpen === false);
  let adding = null;   // which add row is open: 'rule' | 'backlog' | 'routine'
  let addText = '';    // survives re-renders so typing isn't lost

  // Display section header. The add row stays hidden behind the + so the list reads clean.
  function section(kind, label, placeholder) {
    const on = adding === kind;
    return `<div class="sec-head"><span class="lab">${label}</span>` +
      `<button class="add-btn ${on ? 'on' : ''}" data-addtoggle="${kind}" title="${on ? 'Close' : 'Add'}">+</button></div>` +
      (on ? `<div class="addbox"><input id="inp_${kind}" placeholder="${placeholder}" maxlength="300" /><button data-add="${kind}" title="Add (Enter)">↵</button></div>` : '');
  }

  const dndLeft = () => {
    if (!data || !data.dndUntil) return 0;
    return Math.max(0, data.dndUntil - Date.now());
  };

  function render() {
    if (!data) return;
    const { done, total } = data;
    const allDone = total > 0 && done === total;
    const vertical = edge === 'left' || edge === 'right';

    // latch
    const pct = total ? Math.round((done / total) * 100) : 0;
    const latch = $('latch');
    const fill = latch.querySelector('.fill');
    fill.style.height = vertical ? pct + '%' : '100%';
    fill.style.width  = vertical ? '100%' : pct + '%';
    latch.querySelector('.count').textContent = total ? `${done}/${total}` : '—';
    latch.classList.toggle('alldone', allDone);

    // header
    $('dat').textContent = prettyDate(data.date);
    const prog = $('prog');
    prog.textContent = `${done}/${total}`;
    prog.classList.toggle('done', allDone);
    prog.classList.toggle('save-error', !!data.saveError);
    prog.title = data.saveError ? 'Warning: the last change may not have been saved to disk' : '';

    // footer
    const s = data.streak || { current: 0, best: 0 };
    $('streak').innerHTML = s.current > 0
      ? `<b>${s.current}</b> day streak · best ${s.best}`
      : `no streak yet · best ${s.best || 0}`;
    $('week').innerHTML = (data.history || [])
      .map((h) => `<i class="${h.total > 0 && h.done === h.total ? 'hit' : ''}" title="${h.date}: ${h.done}/${h.total} done"></i>`).join('');

    const left = dndLeft();
    const dnd = $('btnDnd');
    dnd.classList.toggle('amber', left > 0);
    dnd.textContent = left > 0 ? `DND ${Math.ceil(left / 3600000)}h` : 'DND';

    const main =
      tab === 'today'    ? viewToday() :
      tab === 'backlog'  ? viewBacklog() :
      tab === 'routines' ? viewRoutines() :
      tab === 'streak'   ? viewStreak() : viewSettings();

    // Rules live in their own column beside the main one, split by a divider.
    $('body').innerHTML =
      `<div class="pane pane-rules">${viewRules()}</div>` +
      `<div class="pane pane-main">${main}</div>`;

    document.body.classList.toggle('rules-open', rulesOpen());
    document.body.classList.toggle('main-open', mainOpen());
    $('tabRules').classList.toggle('active', rulesOpen());
    document.querySelectorAll('.tab[data-tab]')
      .forEach((b) => b.classList.toggle('active', mainOpen() && b.dataset.tab === tab));

    // put back whatever was being typed, and keep the caret at the end
    if (adding) {
      const inp = $('inp_' + adding);
      if (inp) { inp.value = addText; inp.focus(); inp.setSelectionRange(addText.length, addText.length); }
    }
  }

  function viewToday() {
    const add = section('adhoc', 'Today', 'Add a task for today…'); // quick one-off, straight into Today
    const items = [...data.items].sort((a, b) => Number(a.done) - Number(b.done)); // done sink
    if (!items.length) {
      return add + `<div class="empty">Nothing yet — add a task above, set fixed <b>Routines</b>, or pull a goal from <b>Backlog</b>.</div>`;
    }
    const head = items.every((i) => i.done)
      ? `<div class="allclear"><div class="big">All clear 🎉</div><div class="sub">${
          data.streak && data.streak.current ? `${data.streak.current} day streak` : 'Nice one.'
        }</div></div>` : '';
    return add + head + items.map((i) => `
      <div class="row ${i.done ? 'checked' : ''}">
        <button class="chk" data-toggle="${i.id}" aria-pressed="${i.done}"></button>
        ${i.missed && !i.done ? '<span class="dot" title="Missed yesterday"></span>' : ''}
        <span class="txt" data-edit="${i.id}"${i.kind === 'adhoc' ? ' data-kind="adhoc"' : ''} title="${i.kind === 'adhoc' ? 'Double-click to rename · clear the text to delete' : 'Double-click to rename'}">${esc(i.title)}</span>
        ${i.kind === 'backlog' ? '<span class="badge">goal</span>' : ''}
      </div>`).join('');
  }

  function viewRules() {
    const list = data.rules || [];
    const rows = list.length ? `<div class="list" data-sort="rule">` + list.map((r, idx) => `
      <div class="rule" draggable="true" data-dragid="${r.id}">
        <span class="num">${idx + 1}</span>
        <span class="txt" data-edit="${r.id}" data-kind="rule" title="Double-click to rewrite · clear the text to delete · drag to reorder">${esc(r.title)}</span>
      </div>`).join('') + `</div>`
      : `<div class="empty">No rules yet.<br>Write down what keeps you straight — the things worth re-reading when you feel lost.</div>`;
    return section('rule', 'Rules', 'New rule…') + rows;
  }

  function viewBacklog() {
    const list = data.backlog || [];
    const rows = list.length ? `<div class="list" data-sort="backlog">` + list.map((b) => `
      <div class="row" draggable="true" data-dragid="${b.id}">
        <span class="txt" data-edit="${b.id}" data-kind="backlog" title="Double-click to rename · clear the text to delete · drag to reorder">${esc(b.title)}</span>
        <div class="acts" style="opacity:1">
          ${b.pulled ? '<button class="mini on" disabled>in today</button>'
                     : `<button class="mini blue" data-pull="${b.id}">&rarr; Today</button>`}
        </div>
      </div>`).join('') + `</div>`
      : `<div class="empty">No goals queued.<br>Park the things you want to get through this week here, then pull one into Today when you're ready.</div>`;
    return section('backlog', 'Backlog', 'New goal…') + rows;
  }

  function viewRoutines() {
    const list = data.routines || [];
    const rows = list.length ? `<div class="list" data-sort="routine">` + list.map((r) => `
      <div class="row" draggable="true" data-dragid="${r.id}">
        <span class="txt" data-edit="${r.id}" data-kind="routine" title="Double-click to rename · clear the text to delete · drag to reorder">${esc(r.title)}</span>
      </div>`).join('') + `</div>`
      : `<div class="empty">No daily routines yet.<br>These reset every morning at 4am.</div>`;
    return section('routine', 'Daily routines', 'New routine…') + rows;
  }

  let trkMonth = null; // {y, m(0-based)} being viewed; null = current month
  const pad2 = (n) => String(n).padStart(2, '0');

  function viewStreak() {
    const t = data.tracker || { name: 'Discipline', current: 0, best: 0, thisMonth: 0, total: 0, today: '', yesterday: '', yesterdayOn: false, days: [] };
    const daySet = new Set(t.days || []);
    const today = t.today || '';
    const [ty, tmRaw] = today ? today.split('-').map(Number) : [2026, 1];
    const tm = tmRaw - 1; // 0-based current month
    const v = trkMonth || { y: ty, m: tm };
    const first = new Date(v.y, v.m, 1);
    const startDow = first.getDay();                 // 0 = Sunday
    const dim = new Date(v.y, v.m + 1, 0).getDate();  // days in month
    const monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const isCurrentMonth = v.y === ty && v.m === tm;
    const prefix = `${v.y}-${pad2(v.m + 1)}`;
    let monthCount = 0; daySet.forEach((dt) => { if (dt.startsWith(prefix)) monthCount += 1; });

    let cells = '';
    for (let i = 0; i < startDow; i += 1) cells += '<span class="tcell blank"></span>';
    for (let d = 1; d <= dim; d += 1) {
      const date = `${prefix}-${pad2(d)}`;
      const future = today && date > today;
      const cls = ['tcell'];
      if (daySet.has(date)) cls.push('on');
      if (date === today) cls.push('today');
      if (date === t.yesterday) cls.push('yst');
      if (future) cls.push('future');
      cells += `<button class="${cls.join(' ')}"${future ? ' disabled' : ` data-trk="${date}"`} title="${date}">${d}</button>`;
    }
    const dows = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((x) => `<span>${x}</span>`).join('');

    return `<div class="trk">
      <div class="trk-name" data-trkname title="Double-click to rename">${esc(t.name)}<span class="trk-edit">✎</span></div>
      <div class="trk-hero${t.current > 0 ? ' live' : ''}">
        <div class="trk-num">${t.current}</div>
        <div class="trk-lbl">day${t.current === 1 ? '' : 's'} in a row</div>
      </div>
      <div class="trk-stats">
        <div><b>${t.best}</b><span>best</span></div>
        <div><b>${t.thisMonth}</b><span>this month</span></div>
        <div><b>${t.total}</b><span>all time</span></div>
      </div>
      <button class="trk-mark${t.yesterdayOn ? ' done' : ''}" data-trktoggle="${t.yesterday}">
        ${t.yesterdayOn ? '✓ Yesterday counted' : 'Yesterday I was consistent'}
      </button>
      <div class="trk-cal-head">
        <button class="trk-nav" data-trkmonth="prev" title="Previous month">‹</button>
        <span>${monthName} · ${monthCount} day${monthCount === 1 ? '' : 's'}</span>
        <button class="trk-nav" data-trkmonth="next" title="Next month"${isCurrentMonth ? ' disabled' : ''}>›</button>
      </div>
      <div class="trk-dow">${dows}</div>
      <div class="trk-grid">${cells}</div>
      <div class="trk-hint">tap any day to change it</div>
    </div>`;
  }

  function viewSettings() {
    const st = data.settings || {};
    const op = Math.round((st.opacity ?? 0.9) * 100);
    const left = dndLeft();
    return `<div class="set">
      <h2>Appearance</h2>
      <div class="line">
        <span>See-through</span>
        <input type="range" id="opa" min="45" max="100" step="5" value="${op}" />
        <span class="pill" id="opaVal" style="flex:0">${op}%</span>
      </div>
      <div class="hint">Lower = more of your screen shows through the widget.</div>

      <h2>Reminders</h2>
      <div class="line">
        <span>Pop up every</span>
        <span class="pill" style="flex:0">${st.intervalMinutes || 60} min</span>
      </div>
      <div class="line">
        <span>Do not disturb</span>
        <button class="mini ${left > 0 ? 'amber' : ''}" data-dnd="1">
          ${left > 0 ? `on · ${Math.ceil(left / 3600000)}h left` : `off · silence ${st.dndHours || 3}h`}
        </button>
      </div>
      <div class="hint">DND only stops the automatic pop — Alt+W always opens it.</div>

      <h2>Shortcuts</h2>
      <div class="hint">
        <b>Alt+W</b> — hide it completely / bring it back<br>
        <b>Esc</b> — shrink to the edge latch<br>
        Drag the latch or the header to any screen edge; it turns sideways on the top and bottom.
      </div>
    </div>`;
  }

  // ── drag (manual, so a plain click still opens the latch) ──────────────────
  function attachDrag(el, onClick) {
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input')) return;
      drag = { x: e.screenX, y: e.screenY, moved: false, onClick };
      window.taskAPI.dragStart({ x: e.screenX, y: e.screenY });
      e.preventDefault();
    });
  }
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.screenX - drag.x, e.screenY - drag.y) > 4) drag.moved = true;
    if (drag.moved) window.taskAPI.dragMove({ x: e.screenX, y: e.screenY });
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    const { moved, onClick } = drag;
    drag = null;
    window.taskAPI.dragEnd();
    if (!moved && onClick) onClick();
  });

  attachDrag($('latch'), () => window.taskAPI.expand());
  attachDrag($('hdr'), null);

  // ── buttons ────────────────────────────────────────────────────────────────
  $('btnCollapse').addEventListener('click', () => window.taskAPI.collapse());
  $('btnHide').addEventListener('click', () => window.taskAPI.hide());
  $('btnSnooze').addEventListener('click', () => window.taskAPI.snooze());
  $('btnDnd').addEventListener('click', () => act('dnd', {}));
  $('btnSet').addEventListener('click', () => {
    const opening = tab !== 'settings';
    tab = opening ? 'settings' : 'today';
    // settings render in the MAIN column — if it's collapsed, reopen it or the panel looks dead
    if (opening && !mainOpen()) return act('settings', { mainOpen: true });
    render();
  });
  // Both columns are toggles. Clicking the ACTIVE content tab closes that column,
  // so you can sit on rules alone — but never close the last one and end up blank.
  $('tabRules').addEventListener('click', () => {
    const next = !rulesOpen();
    if (!next && !mainOpen()) return;
    act('settings', { rulesOpen: next });
  });
  document.querySelectorAll('.tab[data-tab]').forEach((b) => {
    b.addEventListener('click', () => {
      const t = b.dataset.tab;
      if (mainOpen() && tab === t) {
        if (!rulesOpen()) return;
        return act('settings', { mainOpen: false });
      }
      tab = t;
      trkMonth = null; // always open the tracker on the current month
      if (!mainOpen()) return act('settings', { mainOpen: true });
      render();
    });
  });

  $('body').addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.toggle) return act('toggle', { id: t.dataset.toggle });
    if (t.dataset.trk) return act('trackerToggle', { date: t.dataset.trk });        // grid cell
    if (t.dataset.trktoggle) return act('trackerToggle', { date: t.dataset.trktoggle }); // "yesterday" button
    if (t.dataset.trkmonth) {
      const today = (data.tracker && data.tracker.today) || '';
      const [ty, tmRaw] = today.split('-').map(Number);
      const cur = trkMonth || { y: ty, m: tmRaw - 1 };
      let { y, m } = cur;
      if (t.dataset.trkmonth === 'prev') { m -= 1; if (m < 0) { m = 11; y -= 1; } }
      else { m += 1; if (m > 11) { m = 0; y += 1; } }
      if (y > ty || (y === ty && m > tmRaw - 1)) return; // never past the current month
      trkMonth = { y, m };
      return render();
    }
    if (t.dataset.pull)   return act('pull', { id: t.dataset.pull });
    if (t.dataset.dnd)    return act('dnd', {});
    if (t.dataset.addtoggle) {
      const k = t.dataset.addtoggle;
      adding = adding === k ? null : k;
      addText = '';
      return render();
    }
    if (t.dataset.add) {
      const actions = { routine: 'addRoutine', backlog: 'addBacklog', rule: 'addRule', adhoc: 'addAdhoc' };
      const inp = $('inp_' + t.dataset.add);
      if (!inp) return;
      const title = inp.value.trim();
      if (!title) return;
      addText = ''; // stays open so several can be added in a row
      return act(actions[t.dataset.add], { title });
    }
  });

  // opacity slider — live preview, saved on release
  $('body').addEventListener('input', (e) => {
    if (e.target.id === 'opa') { $('opaVal').textContent = e.target.value + '%'; return; }
    if (e.target.id && e.target.id.startsWith('inp_')) addText = e.target.value;
  });
  $('body').addEventListener('change', (e) => {
    if (e.target.id !== 'opa') return;
    act('settings', { opacity: Number(e.target.value) / 100 });
  });

  // ── drag to reorder (replaces the ↑↓ buttons that were squeezing the text) ──
  let dragRow = null;
  let dropped = false; // a real 'drop' fired — distinguishes a commit from an Esc-cancel
  const REORDER = { rule: 'reorderRules', routine: 'reorderRoutines', backlog: 'reorderBacklog' };

  $('body').addEventListener('dragstart', (e) => {
    const row = e.target.closest('[data-dragid]');
    if (!row) return;
    dragRow = row;
    dropped = false;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', row.dataset.dragid); } catch { /* older engines */ }
  });

  // 'drop' fires ONLY on a genuine release over a valid target (dragover preventDefaulted it).
  // Esc-cancel or dropping into the void fires dragend without a drop — that's our abort signal.
  $('body').addEventListener('drop', (e) => {
    if (dragRow) { e.preventDefault(); dropped = true; }
  });

  $('body').addEventListener('dragover', (e) => {
    if (!dragRow) return;
    const list = e.target.closest('[data-sort]');
    if (!list || list !== dragRow.parentElement) return; // don't drag between lists
    e.preventDefault();
    const rows = [...list.querySelectorAll('[data-dragid]')].filter((r) => r !== dragRow);
    const after = rows.find((r) => {
      const box = r.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2;
    });
    if (after) list.insertBefore(dragRow, after);
    else list.appendChild(dragRow);
  });

  $('body').addEventListener('dragend', () => {
    if (!dragRow) return;
    const list = dragRow.parentElement;
    const wasDropped = dropped;
    dragRow.classList.remove('dragging');
    dragRow = null;
    dropped = false;
    // Cancelled (no drop fired) → re-render from data to restore the original order, don't commit.
    if (!wasDropped || !list || !list.dataset.sort) return render();
    const ids = [...list.querySelectorAll('[data-dragid]')].map((r) => r.dataset.dragid);
    act(REORDER[list.dataset.sort], { ids });
  });

  // double-click a title to rename in place
  // Rename the tracker (its own inline edit — it isn't a list item).
  $('body').addEventListener('dblclick', (e) => {
    const nameEl = e.target.closest('[data-trkname]');
    if (!nameEl) return;
    const old = (data.tracker && data.tracker.name) || 'Discipline';
    const inp = document.createElement('input');
    inp.className = 'inline-edit';
    inp.value = old;
    nameEl.replaceWith(inp);
    inp.focus(); inp.select();
    let done = false;
    const fin = (save) => {
      if (done) return; done = true;
      const v = inp.value.trim();
      if (save && v && v !== old) act('trackerName', { name: v }); else render();
    };
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') fin(true);
      if (ev.key === 'Escape') { ev.stopPropagation(); fin(false); }
    });
    inp.addEventListener('blur', () => fin(true));
  });

  $('body').addEventListener('dblclick', (e) => {
    const span = e.target.closest('.txt[data-edit]');
    if (!span) return;
    const id = span.dataset.edit;
    const old = span.textContent;
    // a draggable parent swallows mouse selection inside the input — turn it off
    // while editing (the next render restores it from the template)
    const row = span.closest('[data-dragid]');
    if (row) row.draggable = false;
    const inp = document.createElement('input');
    inp.className = 'inline-edit';
    inp.value = old;
    span.replaceWith(inp);
    inp.focus(); inp.select();

    const kind = span.dataset.kind; // set on managed lists only, not on Today rows
    const delAction = { rule: 'removeRule', routine: 'removeRoutine', backlog: 'removeBacklog', adhoc: 'removeAdhoc' }[kind];

    let finished = false;
    // `explicit` = the user pressed Enter. Deleting by clearing the text must be a
    // deliberate commit — clicking away from an emptied box just restores the title,
    // otherwise a stray click destroys the item.
    const finish = (save, explicit) => {
      if (finished) return;
      finished = true;
      const v = inp.value.trim();
      if (!save) return render();
      if (!v) return (explicit && delAction) ? act(delAction, { id }) : render();
      if (v !== old) return act('rename', { id, title: v });
      render();
    };
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') finish(true, true);
      // stop Escape here, or the document handler would shrink the whole widget
      if (ev.key === 'Escape') { ev.stopPropagation(); finish(false, false); }
    });
    inp.addEventListener('blur', () => finish(true, false));
  });

  $('body').addEventListener('keydown', (e) => {
    if (!e.target.id || !e.target.id.startsWith('inp_')) return;
    // Escape closes the add row rather than shrinking the whole widget
    if (e.key === 'Escape') { e.stopPropagation(); adding = null; addText = ''; return render(); }
    if (e.key !== 'Enter') return;
    const kind = e.target.id.slice(4);
    const action = { routine: 'addRoutine', backlog: 'addBacklog', rule: 'addRule', adhoc: 'addAdhoc' }[kind];
    if (!action) return;
    const title = e.target.value.trim();
    if (!title) return;
    addText = '';
    act(action, { title });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.taskAPI.collapse();
  });

  // Pin the panel's layout to a fixed size for the duration of the window tween,
  // then hand it back to 100%/100%. Stops the reflow-per-frame that caused the jank.
  window.taskAPI.onAnim((size) => {
    const p = $('panel');
    if (size) {
      p.style.width = size.w + 'px';
      p.style.height = size.h + 'px';
      document.body.classList.add('animating');
    } else {
      p.style.width = '';
      p.style.height = '';
      document.body.classList.remove('animating');
    }
  });

  window.taskAPI.onState((st) => {
    edge = st.edge || 'right';
    // classList, not className — assigning would wipe the rules-open state
    document.body.classList.toggle('expanded', !!st.expanded);
    document.body.classList.toggle('collapsed', !st.expanded);
    ['left', 'right', 'top', 'bottom'].forEach((e) => document.body.classList.toggle('edge-' + e, e === edge));
    // The window can expand (CSS above) without a data refresh. Skip the refresh — which
    // rebuilds the body and would wipe the input — while an inline rename is open. It picks
    // up again on the next interaction, once the rename is committed.
    if (!document.querySelector('.inline-edit')) refresh();
  });

  refresh();
