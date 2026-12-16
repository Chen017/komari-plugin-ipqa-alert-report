/**
 * Self-contained browser script served at
 * GET /api/plugin/ipqa-alert-report/severity-rules-ui.js
 *
 * Mounts the visual drag-and-drop severity & ordering editor inside any
 * element marked with [data-ipqa-sev-editor] in Komari's plugin settings UI.
 */
export const SEVERITY_RULES_UI_SCRIPT = `(function () {
  var API = '/api/plugin/ipqa-alert-report/severity-rules';
  var TIERS = ['CRITICAL', 'WARNING', 'INFO', 'IGNORE'];

  function getTierMeta(isEn) {
    return {
      CRITICAL: {
        title: isEn ? 'CRITICAL' : 'CRITICAL（关键变更）',
        emoji: '🔴',
        color: '#dc2626',
        bg: 'rgba(220,38,38,0.08)',
        bd: 'rgba(220,38,38,0.28)',
      },
      WARNING: {
        title: isEn ? 'WARNING' : 'WARNING（警告）',
        emoji: '🟠',
        color: '#d97706',
        bg: 'rgba(217,119,6,0.08)',
        bd: 'rgba(217,119,6,0.28)',
      },
      INFO: {
        title: isEn ? 'INFO' : 'INFO（信息）',
        emoji: '🔵',
        color: '#2563eb',
        bg: 'rgba(37,99,235,0.08)',
        bd: 'rgba(37,99,235,0.28)',
      },
      IGNORE: {
        title: isEn ? 'IGNORE' : 'IGNORE（忽略）',
        emoji: '⚪',
        color: '#64748b',
        bg: 'rgba(100,116,139,0.08)',
        bd: 'rgba(100,116,139,0.28)',
      },
    };
  }

  function getKindLabels(isEn) {
    return {
      blocked: isEn ? 'unlock failed / blocked' : '解锁失败 / 屏蔽',
      limited: isEn ? 'unlock downgraded (originals/limited)' : '解锁降级（仅自制 / 受限）',
      any_downgrade: isEn ? 'any unlock downgrade' : '解锁降级（全部）',
      region: isEn ? 'unlock region changed' : '解锁地区变动',
      improved: isEn ? 'unlock improved' : '解锁恢复 / 提升',
    };
  }

  function normKey(s) {
    var t = (s || '').trim().toLowerCase();
    var n = t.replace(/[\\s\\-_+.]/g, '');
    var m = {
      dbip: 'dbip',
      'db-ip': 'dbip',
      ipqs: 'ipqs',
      ipqualityscore: 'ipqs',
      amazonpv: 'amazonprimevideo',
      amazonprimevideo: 'amazonprimevideo',
      'disney+': 'disneyplus',
      disneyplus: 'disneyplus',
      youtube: 'youtube',
      ip2location: 'ip2location',
      netflix: 'netflix',
      nf: 'netflix',
    };
    return m[t] || m[n] || n;
  }

  function isDarkTheme() {
    if (document.documentElement.classList.contains('dark')) return true;
    if (document.documentElement.getAttribute('data-theme') === 'dark') return true;
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function initEditor(root) {
    if (!root || root.dataset.inited === '1') return;
    root.dataset.inited = '1';

    var isEn = root.getAttribute('data-lang') === 'en';
    var TIER_META = getTierMeta(isEn);
    var KIND_LABELS = getKindLabels(isEn);

    var state = {
      rules: null,
      catalog: {},
      knownServices: [],
      dirty: false,
      dragId: null,
    };

    var tipEl = root.querySelector('[data-role="tip"]');
    var boardEl = root.querySelector('[data-role="board"]');
    var svcInput = root.querySelector('[data-role="svc-input"]');
    var svcList = root.querySelector('[data-role="svc-list"]');
    var kindSel = root.querySelector('[data-role="kind-sel"]');
    var tierSel = root.querySelector('[data-role="tier-sel"]');
    var addBtn = root.querySelector('[data-role="add-btn"]');
    var saveBtn = root.querySelector('[data-role="save-btn"]');
    var resetBtn = root.querySelector('[data-role="reset-btn"]');
    var reloadBtn = root.querySelector('[data-role="reload-btn"]');

    function setTip(msg, color) {
      if (!tipEl) return;
      tipEl.style.color = color || '#64748b';
      tipEl.textContent = msg || '';
    }

    function ruleLabel(id) {
      if (state.rules && state.rules.labels && state.rules.labels[id]) {
        return state.rules.labels[id];
      }
      if (state.catalog[id]) {
        return isEn ? state.catalog[id].labelEn : state.catalog[id].label;
      }
      var m = /^service:([a-z0-9]+):(blocked|limited|any_downgrade|region|improved)$/.exec(id);
      if (m) {
        var kLabel = KIND_LABELS[m[2]] || m[2];
        return isEn ? m[1] + ': ' + kLabel : m[1] + ' ' + kLabel;
      }
      return id;
    }

    function isServiceRule(id) {
      return id.indexOf('service:') === 0;
    }

    function moveRule(id, targetTier, targetIdx) {
      if (!state.rules) return;
      TIERS.forEach(function (t) {
        var arr = state.rules.tiers[t] || [];
        var i = arr.indexOf(id);
        if (i !== -1) arr.splice(i, 1);
      });
      var dest = state.rules.tiers[targetTier];
      if (!dest) return;
      if (typeof targetIdx === 'number' && targetIdx >= 0 && targetIdx <= dest.length) {
        dest.splice(targetIdx, 0, id);
      } else {
        dest.push(id);
      }
      state.dirty = true;
      render();
      setTip(
        isEn
          ? 'Unsaved changes — click "Save Rules" to apply.'
          : '有未保存的改动，请点击「保存规则」使其生效。',
        '#d97706'
      );
    }

    function stepRule(id, tier, delta) {
      var arr = state.rules && state.rules.tiers[tier];
      if (!arr) return;
      var idx = arr.indexOf(id);
      var next = idx + delta;
      if (idx === -1 || next < 0 || next >= arr.length) return;
      arr.splice(idx, 1);
      arr.splice(next, 0, id);
      state.dirty = true;
      render();
      setTip(
        isEn
          ? 'Order updated — click "Save Rules" to apply.'
          : '顺序已调整，请点击「保存规则」使其生效。',
        '#d97706'
      );
    }

    function removeRule(id) {
      if (!state.rules || !isServiceRule(id)) return;
      TIERS.forEach(function (t) {
        var arr = state.rules.tiers[t] || [];
        var i = arr.indexOf(id);
        if (i !== -1) arr.splice(i, 1);
      });
      if (state.rules.labels) delete state.rules.labels[id];
      state.dirty = true;
      render();
      setTip(
        isEn
          ? 'Service override removed — click "Save Rules" to apply.'
          : '已移除指定服务规则，请点击「保存规则」使其生效。',
        '#d97706'
      );
    }

    function render() {
      if (!boardEl || !state.rules) return;
      boardEl.innerHTML = '';
      var dark = isDarkTheme();

      TIERS.forEach(function (tier) {
        var meta = TIER_META[tier];
        var items = state.rules.tiers[tier] || [];
        var col = document.createElement('div');
        col.style.cssText =
          'border:1px solid ' +
          meta.bd +
          ';background:' +
          meta.bg +
          ';border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px;min-height:92px;';

        col.ondragover = function (e) {
          e.preventDefault();
          col.style.outline = '2px dashed ' + meta.color;
        };
        col.ondragleave = function () {
          col.style.outline = 'none';
        };
        col.ondrop = function (e) {
          e.preventDefault();
          col.style.outline = 'none';
          if (state.dragId) {
            moveRule(state.dragId, tier);
            state.dragId = null;
          }
        };

        var hdr = document.createElement('div');
        hdr.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;font-weight:700;font-size:13px;color:' +
          meta.color +
          ';margin-bottom:2px;';
        hdr.innerHTML =
          '<span>' +
          meta.emoji +
          ' ' +
          meta.title +
          '</span><span style="font-size:11px;opacity:0.85;">' +
          items.length +
          (isEn ? ' rules' : ' 项') +
          '</span>';
        col.appendChild(hdr);

        if (items.length === 0) {
          var empty = document.createElement('div');
          empty.style.cssText =
            'font-size:12px;color:#94a3b8;padding:10px 6px;text-align:center;border:1px dashed rgba(148,163,184,0.35);border-radius:6px;';
          empty.textContent = isEn ? 'Drop rules here' : '将规则拖拽到此处';
          col.appendChild(empty);
        }

        items.forEach(function (id, idx) {
          var card = document.createElement('div');
          card.draggable = true;
          card.style.cssText =
            'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.28);cursor:grab;font-size:12px;user-select:none;' +
            (dark
              ? 'background:rgba(15,23,42,0.55);color:#e2e8f0;'
              : 'background:rgba(255,255,255,0.78);color:#1e293b;');

          card.ondragstart = function (e) {
            state.dragId = id;
            card.style.opacity = '0.5';
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', id);
            }
          };
          card.ondragend = function () {
            card.style.opacity = '1';
            state.dragId = null;
          };
          card.ondragover = function (e) {
            e.preventDefault();
            e.stopPropagation();
            card.style.borderColor = meta.color;
          };
          card.ondragleave = function () {
            card.style.borderColor = 'rgba(148,163,184,0.28)';
          };
          card.ondrop = function (e) {
            e.preventDefault();
            e.stopPropagation();
            card.style.borderColor = 'rgba(148,163,184,0.28)';
            if (state.dragId && state.dragId !== id) {
              moveRule(state.dragId, tier, idx);
              state.dragId = null;
            }
          };

          var left = document.createElement('div');
          left.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;flex:1;';
          var grip = document.createElement('span');
          grip.textContent = '⋮⋮';
          grip.style.cssText = 'opacity:0.45;font-weight:700;flex-shrink:0;';
          var txt = document.createElement('span');
          txt.textContent = ruleLabel(id);
          txt.style.cssText =
            'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;';
          txt.title = ruleLabel(id) + ' (' + id + ')';
          left.appendChild(grip);
          left.appendChild(txt);

          if (isServiceRule(id)) {
            var tag = document.createElement('span');
            tag.textContent = isEn ? 'Service' : '服务';
            tag.style.cssText =
              'font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(139,92,246,0.16);color:#7c3aed;flex-shrink:0;font-weight:600;';
            left.appendChild(tag);
          }

          var ctrl = document.createElement('div');
          ctrl.style.cssText = 'display:flex;align-items:center;gap:3px;flex-shrink:0;';

          function mkBtn(label, title, fn, disabled) {
            var b = document.createElement('button');
            b.type = 'button';
            b.textContent = label;
            b.title = title;
            b.disabled = !!disabled;
            b.style.cssText =
              'padding:2px 5px;font-size:11px;border-radius:4px;border:1px solid rgba(148,163,184,0.35);background:transparent;color:inherit;cursor:' +
              (disabled ? 'not-allowed' : 'pointer') +
              ';opacity:' +
              (disabled ? '0.35' : '0.85') +
              ';line-height:1.2;';
            b.onclick = function (e) {
              e.stopPropagation();
              fn();
            };
            return b;
          }

          ctrl.appendChild(
            mkBtn('↑', isEn ? 'Move up' : '上移', function () {
              stepRule(id, tier, -1);
            }, idx === 0)
          );
          ctrl.appendChild(
            mkBtn('↓', isEn ? 'Move down' : '下移', function () {
              stepRule(id, tier, 1);
            }, idx === items.length - 1)
          );

          var sel = document.createElement('select');
          sel.title = isEn ? 'Change tier' : '切换等级';
          sel.style.cssText =
            'font-size:11px;padding:1px 3px;border-radius:4px;border:1px solid rgba(148,163,184,0.35);background:transparent;color:inherit;cursor:pointer;';
          TIERS.forEach(function (t) {
            var opt = document.createElement('option');
            opt.value = t;
            opt.textContent = TIER_META[t].emoji + ' ' + t;
            if (t === tier) opt.selected = true;
            sel.appendChild(opt);
          });
          sel.onchange = function (e) {
            e.stopPropagation();
            moveRule(id, sel.value);
          };
          ctrl.appendChild(sel);

          if (isServiceRule(id)) {
            ctrl.appendChild(
              mkBtn('✕', isEn ? 'Remove' : '删除', function () {
                removeRule(id);
              }, false)
            );
          }

          card.appendChild(left);
          card.appendChild(ctrl);
          col.appendChild(card);
        });

        boardEl.appendChild(col);
      });
    }

    function loadRules() {
      setTip(isEn ? 'Loading rules...' : '正在加载规则配置...', '#2563eb');
      fetch(API, { method: 'GET', headers: { Accept: 'application/json' } })
        .then(function (res) {
          return res.json().then(function (data) {
            return { ok: res.ok, data: data };
          });
        })
        .then(function (r) {
          if (!r.ok || !r.data || !r.data.success) {
            throw new Error((r.data && r.data.error) || 'HTTP error');
          }
          state.rules = r.data.rules;
          state.catalog = {};
          (r.data.catalog || []).forEach(function (c) {
            state.catalog[c.id] = c;
          });
          state.knownServices = r.data.knownServices || [];
          if (svcList) {
            svcList.innerHTML = '';
            state.knownServices.forEach(function (s) {
              var o = document.createElement('option');
              o.value = s;
              svcList.appendChild(o);
            });
          }
          state.dirty = false;
          render();
          setTip(
            r.data.isDefault
              ? isEn
                ? 'Using default severity rules.'
                : '当前使用默认等级与排序规则。'
              : isEn
                ? 'Custom severity rules active.'
                : '已加载自定义等级与排序规则。',
            '#16a34a'
          );
        })
        .catch(function (err) {
          setTip(
            (isEn ? 'Failed to load rules: ' : '加载规则失败: ') +
              (err && err.message ? err.message : err),
            '#dc2626'
          );
        });
    }

    if (addBtn) {
      addBtn.onclick = function () {
        if (!state.rules) return;
        var rawSvc = ((svcInput && svcInput.value) || '').trim();
        var key = normKey(rawSvc);
        if (!key) {
          setTip(
            isEn
              ? 'Please enter or select a service name (e.g. Netflix).'
              : '请输入或选择一个服务名称（例如 Netflix）。',
            '#dc2626'
          );
          return;
        }
        var kind = kindSel ? kindSel.value : 'limited';
        var target = tierSel ? tierSel.value : 'WARNING';
        var id = 'service:' + key + ':' + kind;
        if (!state.rules.labels) state.rules.labels = {};
        state.rules.labels[id] = isEn
          ? rawSvc + ': ' + (KIND_LABELS[kind] || kind)
          : rawSvc + ' ' + (KIND_LABELS[kind] || kind);
        moveRule(id, target, 0);
        if (svcInput) svcInput.value = '';
      };
    }

    if (saveBtn) {
      saveBtn.onclick = function () {
        if (!state.rules) return;
        saveBtn.disabled = true;
        setTip(isEn ? 'Saving...' : '正在保存...', '#2563eb');
        fetch(API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rules: state.rules }),
        })
          .then(function (res) {
            return res.json().then(function (data) {
              return { ok: res.ok, data: data };
            });
          })
          .then(function (r) {
            saveBtn.disabled = false;
            if (!r.ok || !r.data || !r.data.success) {
              throw new Error((r.data && r.data.error) || 'Save failed');
            }
            state.rules = r.data.rules;
            state.dirty = false;
            render();
            setTip(
              '✅ ' +
                (isEn
                  ? 'Saved and applied immediately to notifications & frontend.'
                  : r.data.message || '已保存并立即生效。'),
              '#16a34a'
            );
          })
          .catch(function (err) {
            saveBtn.disabled = false;
            setTip(
              '❌ ' +
                (isEn ? 'Save failed: ' : '保存失败: ') +
                (err && err.message ? err.message : err),
              '#dc2626'
            );
          });
      };
    }

    if (resetBtn) {
      resetBtn.onclick = function () {
        resetBtn.disabled = true;
        setTip(isEn ? 'Resetting...' : '正在恢复默认...', '#2563eb');
        fetch(API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true }),
        })
          .then(function (res) {
            return res.json().then(function (data) {
              return { ok: res.ok, data: data };
            });
          })
          .then(function (r) {
            resetBtn.disabled = false;
            if (!r.ok || !r.data || !r.data.success) {
              throw new Error((r.data && r.data.error) || 'Reset failed');
            }
            state.rules = r.data.rules;
            state.dirty = false;
            render();
            setTip(
              '✅ ' +
                (isEn ? 'Restored default rules.' : r.data.message || '已恢复默认规则。'),
              '#16a34a'
            );
          })
          .catch(function (err) {
            resetBtn.disabled = false;
            setTip(
              '❌ ' +
                (isEn ? 'Reset failed: ' : '恢复默认失败: ') +
                (err && err.message ? err.message : err),
              '#dc2626'
            );
          });
      };
    }

    if (reloadBtn) {
      reloadBtn.onclick = loadRules;
    }

    loadRules();
  }

  window.__ipqaInitSeverityEditor = initEditor;
  var roots = document.querySelectorAll('[data-ipqa-sev-editor]');
  for (var i = 0; i < roots.length; i++) {
    initEditor(roots[i]);
  }
})();
`;
