import { byId, eventInTargets } from '../utils/domRef.js';
// WeatherRenderer — 头部天气：图标 + 向右横排展开详情
//   - 收起：☀️ 28°
//   - 展开：☀️ 28° 多云 · 18°~29° · 湿度 52% · 北京
//     · 单击空白处（非城市名）→ 刷新天气
//     · 双击城市名 → 进入内联编辑
//   - 全部数据源失败：不显示 ⚠，降级显示节气/物候（🌿 霜降 · 草木黄落，蛰虫咸俯），点击重试
export const WeatherRenderer = {
    _expanded: false,
    _lastData: null,
    _lastClickTime: 0,

    init() {
        if (typeof store === 'undefined' || !store.state || !store.state.ui) return;
        if (store.state.ui.weatherEnabled) {
            this._expanded = !!store.state.ui.weatherExpanded;
            this.refresh();
        }
    },

    async refresh(forceRefresh) {
        const widget = byId('weatherWidget');
        if (!widget) return;

        if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }

        if (typeof store !== 'undefined' && store.state && store.state.ui && !store.state.ui.weatherEnabled) {
            widget.hidden = true;
            widget.innerHTML = '';
            return;
        }

        // 从全局设置同步初始展开状态（支持在设置面板切换后即时生效）
        if (typeof store !== 'undefined' && store.state && store.state.ui && typeof store.state.ui.weatherExpanded !== 'undefined') {
            this._expanded = !!store.state.ui.weatherExpanded;
        }

        widget.hidden = false;
        widget.innerHTML = '<div class="weather-core"><span class="weather-loading">⋯</span></div>';
        widget.setAttribute('aria-label', '天气加载中');
        widget.title = '天气加载中…';
        widget.onclick = null;
        widget.ondblclick = null;

        if (typeof WeatherService === 'undefined') {
            this._renderSolar(widget);
            return;
        }

        try {
            const data = await WeatherService.getWeather({ forceRefresh: !!forceRefresh });
            if (!data) {
                // 失败进节气态时清掉旧数据，避免取消编辑后恢复出过期/旧城市的天气
                this._lastData = null;
                if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
                this._renderSolar(widget);
                return;
            }
            this._lastData = data;
            this._renderNormal(widget, data);
        } catch (e) {
            this._lastData = null;
            this._renderSolar(widget);
        }
    },

    /** 全源失败时的氛围降级：本地节气 + 物候，不编造温度、不露红色错误态 */
    _renderSolar(widget) {
        const summary = (typeof WeatherService !== 'undefined')
            ? WeatherService.formatSummary(null)
            : { icon: '🌿', label: '节气' };
        const detail = (typeof WeatherService !== 'undefined')
            ? WeatherService.formatDetail(null)
            : { phrase: '' };
        const esc = (s) => (typeof HTMLUtils !== 'undefined' && HTMLUtils.escapeHtml)
            ? HTMLUtils.escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s);
        const hint = '天气暂不可用，点此重试';
        widget.classList.remove('weather-widget-error');
        widget.setAttribute('aria-label', summary.label + ' · ' + detail.phrase + '，' + hint);
        widget.title = '天气暂不可用 · 点击展开区重试 · 双击设置城市';
        widget.innerHTML =
            '<div class="weather-core">' +
                '<span class="weather-icon" aria-hidden="true">' + summary.icon + '</span>' +
                '<span class="weather-temp">' + esc(summary.label) + '</span>' +
            '</div>' +
            '<div class="weather-expand">' +
                '<span class="weather-meta">' + esc(detail.phrase) + '</span>' +
                '<span class="weather-sep">·</span>' +
                '<span class="weather-label">' + esc(hint) + '</span>' +
            '</div>';
        if (this._expanded) widget.classList.add('weather-open');
        const self = this;
        widget.onclick = function(ev) {
            if (!ev) return;
            const target = ev.target;
            if (target) {
                if (target.closest && target.closest('input')) return;
                if (target.closest && target.closest('button')) return;
            }
            ev.stopPropagation();
            if (ev.detail >= 2) return;
            if (target && target.closest && target.closest('.weather-expand')) {
                // 正在编辑城市时不吃掉点击，避免刷新把未保存的输入冲掉
                if (widget.querySelector('.weather-city-inline')) return;
                // 延迟重试：给双击留窗口（双击改城市时取消重试，避免第一次点击先把组件重绘掉）
                if (self._retryTimer) clearTimeout(self._retryTimer);
                self._retryTimer = setTimeout(function() {
                    self._retryTimer = null;
                    self.refresh(true);
                }, 240);
            } else {
                self._toggleExpand(widget);
            }
        };
        // 节气态同样允许双击改城市（手填是唯一真理，天气失败时也必须能改）
        widget.ondblclick = function(ev) {
            if (!ev) return;
            const target = ev.target;
            if (target) {
                if (target.closest && target.closest('input')) return;
                if (target.closest && target.closest('button')) return;
            }
            ev.stopPropagation();
            if (self._retryTimer) { clearTimeout(self._retryTimer); self._retryTimer = null; }
            self._showCityEditor(widget);
        };
    },

    _renderNormal(widget, data) {
        const summary = WeatherService.formatSummary(data);
        const d = WeatherService.formatDetail(data);

        const alertText = d.alert ? d.alert.text : '';
        widget.classList.remove('weather-widget-error');
        widget.setAttribute('aria-label', summary.label + ' ' + summary.temperature + '度' +
            (d.umbrella ? '，建议带伞' : '') + (alertText ? '，' + alertText : ''));
        widget.title = '点击展开 · 双击城市名切换城市 · 展开态空白处点击刷新';

        const hasRange = (d.tempMin !== null && d.tempMin !== undefined);
        const hasHumidity = (d.humidity !== undefined && d.humidity !== null);
        const city = (d.cityName && String(d.cityName).trim()) ? String(d.cityName).trim() : '';
        const esc = (s) => (typeof HTMLUtils !== 'undefined' && HTMLUtils.escapeHtml)
            ? HTMLUtils.escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s);
        const escAttr = (s) => (typeof HTMLUtils !== 'undefined' && HTMLUtils.escapeHtmlAttr)
            ? HTMLUtils.escapeHtmlAttr(String(s == null ? '' : s)) : String(s == null ? '' : s);

        // 核心（始终显示）：雨雪雷或官方预警时加一枚小角标，收起态也能看见
        const coreHtml =
            '<span class="weather-icon" aria-hidden="true">' + summary.icon + '</span>' +
            '<span class="weather-temp">' + summary.temperature + '°</span>' +
            (d.umbrella ? '<span class="weather-icon" aria-hidden="true" title="出门带伞">☂</span>' : '') +
            (d.alert ? '<span class="weather-icon" aria-hidden="true" title="' + escAttr(d.alert.title) + '">⚠</span>' : '');

        // 展开部分（横排向右展开）—— 城市在前，不含按钮
        const expandHtml =
            (city ? '<span class="weather-city" data-role="city-name" title="双击切换城市">' + esc(city) + '</span>' : '') +
            '<span class="weather-sep">·</span>' +
            '<span class="weather-label">' + esc(summary.label) + '</span>' +
            (hasRange ? '<span class="weather-sep">·</span><span class="weather-range">' + d.tempMin + '°~' + d.tempMax + '°</span>' : '') +
            (hasHumidity ? '<span class="weather-sep">·</span><span class="weather-meta">湿度 ' + d.humidity + '%</span>' : '') +
            (d.umbrella ? '<span class="weather-sep">·</span><span class="weather-label">带伞</span>' : '') +
            (alertText ? '<span class="weather-sep">·</span><span class="weather-label" title="' + escAttr(d.alert.title) + '">' + esc(alertText) + '</span>' : '');

        widget.innerHTML =
            '<div class="weather-core">' + coreHtml + '</div>' +
            '<div class="weather-expand">' + expandHtml + '</div>';

        if (this._expanded) {
            widget.classList.add('weather-open');
        }

        const self = this;

        // 交互规则：
        //   · 核心区（☀️ 28°）单击 → 切换展开/收起
        //   · 展开态内非城市名区域单击 → 立即刷新天气
        //   · 展开态内城市名单击 → 不动作（保留给双击编辑）
        widget.onclick = function(ev) {
            if (!ev) return;
            const target = ev.target;
            if (target) {
                const input = target.closest && target.closest('input');
                if (input) return;
                const button = target.closest && target.closest('button');
                if (button) return;
            }
            ev.stopPropagation();
            // 双击的第二下（detail=2）不再重复刷新：否则在首击刷新快速成功时
            // 会再打一次请求，抖动失败还会把已成功的天气打成节气态
            if (ev.detail >= 2) return;

            const core = target.closest && target.closest('.weather-core');
            if (core) {
                self._toggleExpand(widget);
                return;
            }
            const expand = target.closest && target.closest('.weather-expand');
            if (expand) {
                const cityEl = target.closest && target.closest('[data-role="city-name"]');
                if (cityEl) return; // 城市名单击不动作（留给双击）
                if (widget.querySelector('.weather-city-inline')) return; // 编辑中不刷新，避免丢输入
                self.refresh(true);
                return;
            }
            // 其他空白：走默认切换展开
            self._toggleExpand(widget);
        };

        // 双击城市名 → 进入编辑
        widget.ondblclick = function(ev) {
            if (!ev) return;
            const target = ev.target;
            const cityEl = target.closest && target.closest('[data-role="city-name"]');
            if (!cityEl) return;
            ev.stopPropagation();
            self._showCityEditor(widget);
        };
    },

    _toggleExpand(widget) {
        this._expanded = !this._expanded;
        if (this._expanded) {
            widget.classList.add('weather-open');
            const self = this;
            setTimeout(function() {
                document.addEventListener('click', function outsideClose(e) {
                    if (!self._expanded) {
                        document.removeEventListener('click', outsideClose);
                        return;
                    }
                    const w = byId('weatherWidget');
                    if (!w || !eventInTargets(e, w)) {
                        self._expanded = false;
                        if (w) w.classList.remove('weather-open');
                        document.removeEventListener('click', outsideClose);
                    }
                });
            }, 0);
        } else {
            widget.classList.remove('weather-open');
        }
    },

    _showCityEditor(widget) {
        const expand = widget.querySelector('.weather-expand');
        if (!expand) return;
        // 编辑框在展开区里：先确保展开，否则收起态下双击核心区会把输入框开在不可见区域
        this._expanded = true;
        widget.classList.add('weather-open');
        const manualCity = (typeof WeatherService !== 'undefined' && typeof WeatherService.getManualCity === 'function')
            ? WeatherService.getManualCity()
            : '';

        const escAttr = (s) => (typeof HTMLUtils !== 'undefined' && HTMLUtils.escapeHtmlAttr)
            ? HTMLUtils.escapeHtmlAttr(String(s == null ? '' : s)) : String(s == null ? '' : s);
        expand.innerHTML =
            '<input type="text" class="weather-city-inline" placeholder="城市名，回车保存（留空默认北京）" value="' + escAttr(manualCity || '') + '" />' +
            '<span class="weather-actions">' +
                '<button class="weather-btn weather-btn-active" data-role="submit-city" title="确认" aria-label="确认">' +
                    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' +
                '</button>' +
                '<button class="weather-btn" data-role="cancel-city" title="取消" aria-label="取消">' +
                    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
                '</button>' +
            '</span>';

        const input = expand.querySelector('.weather-city-inline');
        if (input) {
            input.focus();
            input.select && input.select();
        }

        const self = this;
        const submit = function() {
            const val = input ? (input.value || '').trim() : '';
            if (typeof WeatherService !== 'undefined' && typeof WeatherService.setManualCity === 'function') {
                WeatherService.setManualCity(val.length > 0 ? val : null);
            }
            if (typeof store !== 'undefined' && typeof store.setWeatherCity === 'function') {
                store.setWeatherCity(val.length > 0 ? val : '');
            }
            self.refresh(true);
        };
        const cancel = function() {
            if (self._lastData) self._renderNormal(widget, self._lastData);
            else self._renderSolar(widget);
        };

        const submitBtn = expand.querySelector('[data-role="submit-city"]');
        if (submitBtn) submitBtn.addEventListener('click', function(ev) { ev.stopPropagation(); submit(); });
        const cancelBtn = expand.querySelector('[data-role="cancel-city"]');
        if (cancelBtn) cancelBtn.addEventListener('click', function(ev) { ev.stopPropagation(); cancel(); });
        if (input) {
            input.addEventListener('keydown', function(ev) {
                ev.stopPropagation();
                if (ev.key === 'Enter') submit();
                else if (ev.key === 'Escape') cancel();
            });
            input.addEventListener('click', function(ev) { ev.stopPropagation(); });
        }
    },

};

window.WeatherRenderer = WeatherRenderer;

// QuoteRenderer — 头部语录：右侧对齐，短文字 + 作者
//   · 点击 → 换一条
//   · 数据优先来自 store.state.ui.quoteSource（Obsidian 笔记）
//     若无或为空，使用 QuoteService 内置竹林七贤语录
export const QuoteRenderer = {
    _lastQuote: null,

    init() {
        if (typeof store === 'undefined' || !store.state || !store.state.ui) return;
        if (store.state.ui.quoteEnabled) this.refresh();
    },

    async refresh() {
        const widget = byId('quoteWidget');
        if (!widget) return;

        if (typeof store !== 'undefined' && store.state && store.state.ui && !store.state.ui.quoteEnabled) {
            widget.hidden = true;
            widget.innerHTML = '';
            return;
        }

        if (typeof QuoteService === 'undefined') {
            widget.hidden = true;
            return;
        }

        widget.hidden = false;
        widget.setAttribute('aria-label', '语录');
        widget.title = '点击换一条';

        const quote = await QuoteService.getRandomQuote();
        this._lastQuote = quote;

        const text = (quote && quote.text) ? String(quote.text) : '';
        const author = (quote && quote.author) ? String(quote.author) : '';
        if (!text) {
            widget.hidden = true;
            return;
        }

        widget.innerHTML =
            '<span class="quote-text">' +
                '<span class="quote-mark quote-open">「</span>' +
                '<span class="quote-content">' + text + '</span>' +
                '<span class="quote-mark quote-close">」</span>' +
            '</span>' +
            (author ? '<span class="quote-author">— ' + author + '</span>' : '');

        const self = this;
        widget.onclick = function(ev) {
            if (ev) ev.stopPropagation();
            self.refresh();
        };
    }
};

window.QuoteRenderer = QuoteRenderer;
