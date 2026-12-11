/*
 * System Health Monitor - browser client
 * Framework-agnostic dashboard. Works as a <script> tag or a bundler import.
 */
(function (global) {
    'use strict';

    var CHART_JS_URL = 'https://cdn.jsdelivr.net/npm/chart.js@4.6.3/dist/chart.umd.min.js';
    var CHART_JS_INTEGRITY = 'sha384-15+MaZPOQzB6LgzespevqKOM2SRE6r5627BhWsFOtm0OQQS0adbw35Gsmt3mxPVE';

    var DEFAULTS = {
        apiEndpoint: '/_system-health',
        refreshInterval: 4000,
        historySize: 50,
        requestTimeout: 10000,
        // Extra request headers, e.g. { Authorization: 'Bearer <token>' }.
        headers: null,
        // fetch() credentials mode. Use 'include' for a dashboard on another
        // origin that authenticates with cookies or basic auth.
        credentials: 'same-origin',
        // Set to a self-hosted URL for offline or strict-CSP environments, or to
        // null if your page already loads Chart.js 4.
        chartJsUrl: CHART_JS_URL,
        chartJsIntegrity: CHART_JS_INTEGRITY,
        // Dashboard heading.
        title: 'System Health',
        // Hide panels: { cpu: false, memory: false, network: false, info: false, requests: false, checks: false, disk: false }
        panels: {},
        chartColors: {
            cpu: '#2ecc71',
            memory: '#3498db',
            network: '#9b59b6',
            gpu: '#f1c40f'
        }
    };

    var chartJsPromise = null;
    var instances = [];

    function escapeHtml(value) {
        return String(value === undefined || value === null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function addAlpha(color, opacity) {
        if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) {
            var r = parseInt(color.slice(1, 3), 16);
            var g = parseInt(color.slice(3, 5), 16);
            var b = parseInt(color.slice(5, 7), 16);
            return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + opacity + ')';
        }
        return color;
    }

    // Merge newly fetched samples into the local history, keyed by timestamp,
    // keeping at most `limit` of the newest.
    function mergeHistory(existing, incoming, limit) {
        var seen = {};
        var merged = [];
        var all = (existing || []).concat(incoming || []);
        for (var i = 0; i < all.length; i++) {
            var item = all[i];
            if (!item || !item.timestamp || seen[item.timestamp]) continue;
            seen[item.timestamp] = true;
            merged.push(item);
        }
        merged.sort(function (a, b) { return Date.parse(a.timestamp) - Date.parse(b.timestamp); });
        return merged.slice(-limit);
    }

    function buildUrl(endpoint, since) {
        if (!since) return endpoint;
        return endpoint + (endpoint.indexOf('?') === -1 ? '?' : '&') + 'since=' + encodeURIComponent(since);
    }

    function loadChartJS(config) {
        if (typeof global.Chart !== 'undefined') return Promise.resolve(global.Chart);
        if (!config.chartJsUrl) {
            return Promise.reject(new Error('Chart.js is not loaded and chartJsUrl is null'));
        }
        if (!chartJsPromise) {
            chartJsPromise = new Promise(function (resolve, reject) {
                var script = document.createElement('script');
                script.src = config.chartJsUrl;
                if (config.chartJsIntegrity && config.chartJsUrl === CHART_JS_URL) {
                    script.integrity = config.chartJsIntegrity;
                    script.crossOrigin = 'anonymous';
                }
                script.onload = function () { resolve(global.Chart); };
                script.onerror = function () {
                    chartJsPromise = null;
                    reject(new Error('Failed to load Chart.js from ' + config.chartJsUrl));
                };
                document.head.appendChild(script);
            });
        }
        return chartJsPromise;
    }

    var CARD = 'background: white; padding: 20px; border-radius: 12px; box-shadow: 0 4px 12px rgba(0,0,0,0.05); display: flex; flex-direction: column;';
    var HEADING = 'margin: 0 0 15px 0; font-size: 1.3em; color: #555; border-bottom: 1px solid #eee; padding-bottom: 10px;';

    function template(title) {
        return '' +
            '<div style="font-family: -apple-system, BlinkMacSystemFont, \'Segoe UI\', Roboto, sans-serif; padding: 25px; background: #f4f6f8; border-radius: 12px;">' +
                '<div style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 25px;">' +
                    '<h2 style="margin: 0; color: #2c3e50; font-size: 1.8em;">' + escapeHtml(title) + '</h2>' +
                    '<span data-shm="status" style="padding: 8px 15px; border-radius: 6px; background: #ddd; font-size: 1em; font-weight: 600;">Connecting...</span>' +
                '</div>' +
                '<div data-shm="alerts" style="display: none; margin-bottom: 20px; padding: 12px 16px; border-radius: 8px; background: #fdecea; color: #922; font-weight: 600;"></div>' +
                '<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 500px), 1fr)); gap: 30px;">' +
                    '<div data-shm-panel="cpu" style="' + CARD + ' min-height: 400px;"><h3 style="' + HEADING + '">CPU Usage (%)</h3><div style="flex-grow: 1; position: relative;"><canvas data-shm="cpu-chart"></canvas></div></div>' +
                    '<div data-shm-panel="memory" style="' + CARD + ' min-height: 400px;"><h3 style="' + HEADING + '">Memory Used (GB)</h3><div style="flex-grow: 1; position: relative;"><canvas data-shm="mem-chart"></canvas></div></div>' +
                    '<div data-shm-panel="network" style="' + CARD + ' min-height: 400px;"><h3 style="' + HEADING + '">Network Traffic (KB/s)</h3><div style="flex-grow: 1; position: relative;"><canvas data-shm="net-chart"></canvas>' +
                        '<div data-shm="net-unavailable" style="display: none; position: absolute; inset: 0; align-items: center; justify-content: center; color: #888; text-align: center; padding: 20px;">Network traffic is not available on this platform yet.</div></div></div>' +
                    '<div data-shm-panel="info" style="' + CARD + ' min-height: 400px;"><h3 style="' + HEADING + '">GPU &amp; System Info</h3><div data-shm="info" style="font-size: 1.1em; line-height: 1.8; color: #333; flex-grow: 1;">Loading...</div></div>' +
                    '<div data-shm="checks-section" style="' + CARD + ' display: none; grid-column: 1 / -1;"><h3 style="' + HEADING + '">Health Checks</h3><div data-shm="checks" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 12px;"></div></div>' +
                    '<div data-shm="requests-section" style="display: none; grid-column: 1 / -1;">' +
                        '<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 500px), 1fr)); gap: 30px;">' +
                            '<div style="' + CARD + ' min-height: 400px;"><h3 style="' + HEADING + '">Requests per Second</h3><div style="flex-grow: 1; position: relative;"><canvas data-shm="rps-chart"></canvas></div></div>' +
                            '<div style="' + CARD + ' min-height: 400px;"><h3 style="' + HEADING + '">Response Time (ms)</h3><div style="flex-grow: 1; position: relative;"><canvas data-shm="latency-chart"></canvas></div></div>' +
                            '<div style="' + CARD + ' grid-column: 1 / -1;"><h3 style="' + HEADING + '">Top Routes <span data-shm="routes-note" style="font-size: 0.7em; color: #999; font-weight: normal;"></span></h3><div data-shm="routes" style="overflow-x: auto;">No requests yet.</div></div>' +
                        '</div>' +
                    '</div>' +
                    '<div data-shm-panel="disk" style="' + CARD + ' grid-column: 1 / -1;"><h3 style="' + HEADING + '">Disk Usage</h3><div data-shm="disk" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 20px;">Loading...</div></div>' +
                '</div>' +
            '</div>';
    }

    function Instance(container, config) {
        this.container = container;
        this.config = config;
        this.charts = {};
        this.history = [];
        this.timer = null;
        this.inFlight = null;
        this.destroyed = false;
    }

    Instance.prototype.el = function (name) {
        return this.container.querySelector('[data-shm="' + name + '"]');
    };

    Instance.prototype.render = function (Chart) {
        if (this.destroyed) return;
        this.container.innerHTML = template(this.config.title);
        this.applyPanels();
        this.Chart = Chart;
        var config = this.config;
        var common = {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            spanGaps: false,
            plugins: { legend: { labels: { font: { size: 14 } } } },
            scales: { x: { ticks: { font: { size: 12 } } }, y: { ticks: { font: { size: 12 } }, beginAtZero: true } }
        };
        var line = function (label, color, fill) {
            return { label: label, data: [], borderColor: color, tension: 0.3, fill: fill, backgroundColor: addAlpha(color, 0.1) };
        };
        this.charts.cpu = new Chart(this.el('cpu-chart').getContext('2d'), {
            type: 'line',
            data: { labels: [], datasets: [line('CPU %', config.chartColors.cpu, true)] },
            options: Object.assign({}, common, { scales: Object.assign({}, common.scales, { y: { beginAtZero: true, max: 100 } }) })
        });
        this.charts.memory = new Chart(this.el('mem-chart').getContext('2d'), {
            type: 'line',
            data: { labels: [], datasets: [line('Used memory (GB)', config.chartColors.memory, true)] },
            options: Object.assign({}, common, { scales: Object.assign({}, common.scales, { y: { beginAtZero: true } }) })
        });
        this.charts.network = new Chart(this.el('net-chart').getContext('2d'), {
            type: 'line',
            data: { labels: [], datasets: [line('Download (KB/s)', '#3498db', false), line('Upload (KB/s)', '#e67e22', false)] },
            options: common
        });
        this.poll();
    };

    Instance.prototype.setStatus = function (text, background) {
        var el = this.el('status');
        if (!el) return;
        el.textContent = text;
        el.style.background = background;
        el.style.color = 'white';
    };

    Instance.prototype.poll = function () {
        var self = this;
        if (self.destroyed) return;
        if (!self.container.isConnected) {
            self.destroy();
            return;
        }
        var last = self.history.length ? self.history[self.history.length - 1].timestamp : null;
        var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var abortTimer = controller ? setTimeout(function () { controller.abort(); }, self.config.requestTimeout) : null;

        var init = { headers: self.config.headers || {}, credentials: self.config.credentials || 'same-origin' };
        if (controller) init.signal = controller.signal;

        self.inFlight = fetch(buildUrl(self.config.apiEndpoint, last), init)
            .then(function (res) {
                if (!res.ok) throw new Error('HTTP ' + res.status);
                return res.json();
            })
            .then(function (payload) { self.update(payload); })
            .catch(function (err) {
                if (self.destroyed) return;
                console.warn('System Health Monitor: fetch error', err);
                self.setStatus('Offline', '#e74c3c');
            })
            .then(function () {
                if (abortTimer) clearTimeout(abortTimer);
                self.inFlight = null;
                if (!self.destroyed) {
                    self.timer = setTimeout(function () { self.poll(); }, self.config.refreshInterval);
                }
            });
    };

    Instance.prototype.update = function (payload) {
        if (this.destroyed || !payload) return;
        // Accept both { data, history } (current) and a bare sample (very old servers).
        var metrics = payload.data !== undefined ? payload.data : payload;
        var incoming = payload.history || [];
        this.history = mergeHistory(this.history, incoming, this.config.historySize);

        var alertsEl = this.el('alerts');
        var alerts = payload.alerts || [];
        if (alertsEl) {
            alertsEl.style.display = alerts.length ? 'block' : 'none';
            alertsEl.innerHTML = alerts.map(function (a) { return escapeHtml(a.message); }).join('<br>');
        }

        if (!metrics) {
            this.setStatus('Starting...', '#7f8c8d');
            return;
        }
        if (payload.stale || payload.status === 'stale') {
            this.setStatus('Stale data', '#e67e22');
        } else if (payload.status === 'warning') {
            this.setStatus('Warning', '#e67e22');
        } else {
            this.setStatus('Live', '#27ae60');
        }

        this.renderInfo(metrics);
        this.renderDisks(metrics.disk);
        this.renderCharts(metrics);
        this.renderRequests();
        this.renderChecks(metrics);
    };

    Instance.prototype.renderInfo = function (metrics) {
        var infoEl = this.el('info');
        var s = metrics.system;
        if (!s || !infoEl) return;
        var row = function (label, value) {
            return '<div style="margin-bottom: 10px;"><strong>' + label + ':</strong> ' + escapeHtml(value) + '</div>';
        };
        var gpu = Array.isArray(s.gpu) && s.gpu.length ? s.gpu.join(', ') : 'N/A';
        var c = metrics.container;
        var containerText = null;
        if (c) {
            var parts = ['cgroup v' + c.cgroupVersion];
            if (typeof c.memoryLimit === 'number') parts.push(c.memoryLimit + ' MB memory limit');
            if (typeof c.cpuLimitCores === 'number') parts.push(c.cpuLimitCores + ' CPU limit');
            containerText = parts.join(', ');
        }
        infoEl.innerHTML =
            (containerText ? row('Container', containerText) : '') +
            row('OS', s.platform + ' ' + ((s.osInfo && s.osInfo.raw) || '')) +
            row('Hostname', s.hostname) +
            row('Uptime', s.uptimeFormatted) +
            row('CPU Model', s.cpuModel) +
            row('Cores', s.cpuCount) +
            row('GPU', gpu);
    };

    Instance.prototype.renderDisks = function (disks) {
        var diskEl = this.el('disk');
        if (!diskEl || !Array.isArray(disks)) return;
        if (!disks.length) {
            diskEl.textContent = 'No disk information available.';
            return;
        }
        var size = function (v) { return typeof v === 'number' ? v + ' GB' : escapeHtml(v); };
        diskEl.innerHTML = disks.map(function (d) {
            var pct = Math.max(0, Math.min(100, Number(d.usagePercent) || 0));
            return '' +
                '<div style="background: #f9f9f9; padding: 15px; border-radius: 8px; border: 1px solid #eee;">' +
                    '<div style="display:flex; justify-content:space-between; gap: 8px; margin-bottom: 8px;">' +
                        '<strong style="font-size:1.1em; word-break: break-all;">' + escapeHtml(d.mount || d.drive) + '</strong>' +
                        '<span style="color:#666; white-space: nowrap;">' + pct + '% used</span>' +
                    '</div>' +
                    '<div style="background:#e0e0e0; height:10px; width:100%; border-radius:5px; overflow:hidden;">' +
                        '<div style="background:' + (pct > 80 ? '#e74c3c' : '#2ecc71') + '; width:' + pct + '%; height:100%;"></div>' +
                    '</div>' +
                    '<div style="margin-top: 8px; font-size: 0.9em; color: #777;">' + size(d.used) + ' used of ' + size(d.total) + '</div>' +
                '</div>';
        }).join('');
    };

    Instance.prototype.renderCharts = function (metrics) {
        var history = this.history;
        var labels = history.map(function (h) { return new Date(h.timestamp).toLocaleTimeString(); });
        var mb = function (v) { return typeof v === 'number' ? Math.round((v / 1024) * 100) / 100 : null; };

        if (this.charts.cpu) {
            this.charts.cpu.data.labels = labels;
            this.charts.cpu.data.datasets[0].data = history.map(function (h) {
                return h.system && typeof h.system.cpuPercent === 'number' ? h.system.cpuPercent : null;
            });
            this.charts.cpu.update('none');
        }

        if (this.charts.memory) {
            this.charts.memory.data.labels = labels;
            this.charts.memory.data.datasets[0].data = history.map(function (h) {
                var m = h.memory || {};
                if (typeof m.systemUsed === 'number') return mb(m.systemUsed);
                if (typeof m.systemTotal === 'number' && typeof m.systemFree === 'number') return mb(m.systemTotal - m.systemFree);
                return null;
            });
            if (metrics.memory && typeof metrics.memory.systemTotal === 'number') {
                this.charts.memory.options.scales.y.max = mb(metrics.memory.systemTotal);
                this.charts.memory.data.datasets[0].label = metrics.memory.scope === 'container'
                    ? 'Used memory (GB, of container limit)'
                    : 'Used memory (GB)';
            }
            this.charts.memory.update('none');
        }

        if (this.charts.network) {
            var unavailable = !(metrics.network && metrics.network.speed);
            var overlay = this.el('net-unavailable');
            if (overlay) overlay.style.display = unavailable ? 'flex' : 'none';
            var kb = function (v) { return typeof v === 'number' ? Math.round((v / 1024) * 10) / 10 : null; };
            this.charts.network.data.labels = labels;
            this.charts.network.data.datasets[0].data = history.map(function (h) { return h.network && h.network.speed ? kb(h.network.speed.rx_sec) : null; });
            this.charts.network.data.datasets[1].data = history.map(function (h) { return h.network && h.network.speed ? kb(h.network.speed.tx_sec) : null; });
            this.charts.network.update('none');
        }
    };

    // Aggregate per-route figures across the windows in the visible history.
    function aggregateRoutes(history) {
        var byKey = {};
        history.forEach(function (h) {
            var routes = (h.requests && h.requests.routes) || [];
            routes.forEach(function (r) {
                var key = r.method + ' ' + r.route;
                var a = byKey[key] || (byKey[key] = { method: r.method, route: r.route, count: 0, errors4xx: 0, errors5xx: 0, totalMs: 0, maxMs: 0, worstP95: 0 });
                a.count += r.count;
                a.errors4xx += r.errors4xx;
                a.errors5xx += r.errors5xx;
                a.totalMs += (r.avgMs || 0) * r.count;
                a.maxMs = Math.max(a.maxMs, r.maxMs || 0);
                a.worstP95 = Math.max(a.worstP95, r.p95Ms || 0);
            });
        });
        return Object.keys(byKey).map(function (k) { return byKey[k]; })
            .sort(function (a, b) { return b.count - a.count; })
            .slice(0, 15);
    }

    Instance.prototype.renderRequests = function () {
        var history = this.history;
        var tracked = history.some(function (h) { return h.requests; });
        var section = this.el('requests-section');
        if (!section) return;
        section.style.display = tracked && this.panelOn('requests') ? 'block' : 'none';
        if (!tracked || !this.Chart || !this.panelOn('requests')) return;

        var config = this.config;
        var Chart = this.Chart;
        var line = function (label, color) {
            return { label: label, data: [], borderColor: color, backgroundColor: addAlpha(color, 0.1), tension: 0.3, fill: false, spanGaps: false };
        };
        var options = {
            responsive: true, maintainAspectRatio: false, animation: false,
            plugins: { legend: { labels: { font: { size: 14 } } } },
            scales: { y: { beginAtZero: true } }
        };
        // Created on first use: Chart.js cannot size a canvas while it is hidden.
        if (!this.charts.rps) {
            this.charts.rps = new Chart(this.el('rps-chart').getContext('2d'), {
                type: 'line',
                data: { labels: [], datasets: [line('2xx / 3xx', '#27ae60'), line('4xx', '#e67e22'), line('5xx', '#e74c3c')] },
                options: options
            });
        }
        if (!this.charts.latency) {
            this.charts.latency = new Chart(this.el('latency-chart').getContext('2d'), {
                type: 'line',
                data: { labels: [], datasets: [line('p50', config.chartColors.cpu), line('p95', '#e67e22'), line('p99', '#e74c3c')] },
                options: options
            });
        }

        var labels = history.map(function (h) { return new Date(h.timestamp).toLocaleTimeString(); });
        var perSec = function (h, keys) {
            var r = h.requests;
            if (!r || !r.windowSeconds) return null;
            var n = 0;
            keys.forEach(function (k) { n += (r.status && r.status[k]) || 0; });
            return Math.round((n / r.windowSeconds) * 10) / 10;
        };
        var lat = function (h, key) { return h.requests && h.requests.latency ? h.requests.latency[key] : null; };

        this.charts.rps.data.labels = labels;
        this.charts.rps.data.datasets[0].data = history.map(function (h) { return perSec(h, ['2xx', '3xx']); });
        this.charts.rps.data.datasets[1].data = history.map(function (h) { return perSec(h, ['4xx']); });
        this.charts.rps.data.datasets[2].data = history.map(function (h) { return perSec(h, ['5xx']); });
        this.charts.rps.update('none');

        this.charts.latency.data.labels = labels;
        this.charts.latency.data.datasets[0].data = history.map(function (h) { return lat(h, 'p50Ms'); });
        this.charts.latency.data.datasets[1].data = history.map(function (h) { return lat(h, 'p95Ms'); });
        this.charts.latency.data.datasets[2].data = history.map(function (h) { return lat(h, 'p99Ms'); });
        this.charts.latency.update('none');

        var routesEl = this.el('routes');
        var note = this.el('routes-note');
        var routes = aggregateRoutes(history);
        if (note) note.textContent = history.length ? '(last ' + history.length + ' samples)' : '';
        if (!routesEl) return;
        if (!routes.length) {
            routesEl.textContent = 'No requests in this period.';
            return;
        }
        var th = 'text-align: left; padding: 8px 12px; border-bottom: 2px solid #eee; color: #555; white-space: nowrap;';
        var td = 'padding: 8px 12px; border-bottom: 1px solid #f0f0f0; white-space: nowrap;';
        var num = td + ' text-align: right;';
        routesEl.innerHTML =
            '<table style="width: 100%; border-collapse: collapse; font-size: 0.95em;">' +
            '<thead><tr>' +
                '<th style="' + th + '">Route</th>' +
                '<th style="' + th + ' text-align: right;">Requests</th>' +
                '<th style="' + th + ' text-align: right;">4xx</th>' +
                '<th style="' + th + ' text-align: right;">5xx</th>' +
                '<th style="' + th + ' text-align: right;">Avg (ms)</th>' +
                '<th style="' + th + ' text-align: right;">Worst p95 (ms)</th>' +
                '<th style="' + th + ' text-align: right;">Max (ms)</th>' +
            '</tr></thead><tbody>' +
            routes.map(function (r) {
                var avg = r.count ? Math.round((r.totalMs / r.count) * 10) / 10 : 0;
                return '<tr>' +
                    '<td style="' + td + ' font-family: monospace;"><strong>' + escapeHtml(r.method) + '</strong> ' + escapeHtml(r.route) + '</td>' +
                    '<td style="' + num + '">' + r.count + '</td>' +
                    '<td style="' + num + (r.errors4xx ? ' color: #e67e22;' : '') + '">' + r.errors4xx + '</td>' +
                    '<td style="' + num + (r.errors5xx ? ' color: #e74c3c; font-weight: 600;' : '') + '">' + r.errors5xx + '</td>' +
                    '<td style="' + num + '">' + avg + '</td>' +
                    '<td style="' + num + '">' + r.worstP95 + '</td>' +
                    '<td style="' + num + '">' + r.maxMs + '</td>' +
                '</tr>';
            }).join('') +
            '</tbody></table>';
    };

    Instance.prototype.applyPanels = function () {
        var panels = this.config.panels || {};
        var self = this;
        Object.keys(panels).forEach(function (name) {
            if (panels[name] !== false) return;
            var el = self.container.querySelector('[data-shm-panel="' + name + '"]');
            if (el) el.style.display = 'none';
        });
    };

    Instance.prototype.panelOn = function (name) {
        return !this.config.panels || this.config.panels[name] !== false;
    };

    Instance.prototype.renderChecks = function (metrics) {
        var section = this.el('checks-section');
        var list = this.el('checks');
        if (!section || !list) return;
        var result = metrics.checks;
        if (!this.panelOn('checks') || !result || !result.checks || !Object.keys(result.checks).length) {
            section.style.display = 'none';
            return;
        }
        section.style.display = 'flex';
        list.innerHTML = Object.keys(result.checks).map(function (name) {
            var c = result.checks[name];
            var ok = c.status === 'ok';
            return '<div style="padding: 12px 14px; border-radius: 8px; border: 1px solid ' + (ok ? '#d4efdf' : '#f5c6cb') + '; background: ' + (ok ? '#f4fbf7' : '#fdecea') + ';">' +
                '<div style="display: flex; justify-content: space-between; gap: 8px;"><strong>' + escapeHtml(name) + '</strong>' +
                '<span style="font-weight: 600; color: ' + (ok ? '#27ae60' : '#c0392b') + ';">' + (ok ? 'OK' : 'FAILING') + '</span></div>' +
                '<div style="margin-top: 6px; font-size: 0.9em; color: #777;">' + escapeHtml(c.durationMs) + ' ms' +
                (c.error ? ' &middot; ' + escapeHtml(c.error) : '') + '</div>' +
            '</div>';
        }).join('');
    };

    Instance.prototype.destroy = function () {
        this.destroyed = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        for (var key in this.charts) {
            if (this.charts[key] && typeof this.charts[key].destroy === 'function') this.charts[key].destroy();
        }
        this.charts = {};
        var idx = instances.indexOf(this);
        if (idx !== -1) instances.splice(idx, 1);
    };

    var SystemHealthClient = {
        config: DEFAULTS,

        /**
         * Render a dashboard into a container.
         * @param {string|HTMLElement} target  element id or element
         * @param {object} [options]
         * @returns {{ stop: Function, destroy: Function } | undefined}
         */
        initMonitor: function (target, options) {
            var container = typeof target === 'string' ? document.getElementById(target) : target;
            if (!container) {
                console.error('SystemHealthMonitor: container ' + target + ' not found.');
                return undefined;
            }

            // Re-initialising the same container (for example React StrictMode
            // running an effect twice) replaces the old dashboard instead of
            // leaving a second poller running.
            for (var i = instances.length - 1; i >= 0; i--) {
                if (instances[i].container === container) instances[i].destroy();
            }

            var opts = options || {};
            var config = Object.assign({}, DEFAULTS, opts, {
                chartColors: Object.assign({}, DEFAULTS.chartColors, opts.chartColors || {})
            });
            var instance = new Instance(container, config);
            instances.push(instance);

            loadChartJS(config)
                .then(function (Chart) { instance.render(Chart); })
                .catch(function (err) {
                    console.error('SystemHealthMonitor:', err.message);
                    container.textContent = 'System Health Monitor could not load Chart.js. ' + err.message;
                });

            var controller = {
                stop: function () { instance.destroy(); },
                destroy: function () { instance.destroy(); }
            };
            return controller;
        },

        /** Stop every dashboard on the page. */
        stop: function () {
            instances.slice().forEach(function (instance) { instance.destroy(); });
        },

        addAlpha: addAlpha,

        // Exposed for unit tests.
        _internals: { escapeHtml: escapeHtml, mergeHistory: mergeHistory, buildUrl: buildUrl, aggregateRoutes: aggregateRoutes, CHART_JS_URL: CHART_JS_URL }
    };

    global.SystemHealthClient = SystemHealthClient;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SystemHealthClient;
    }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
