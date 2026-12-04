'use client';

/**
 * Social Media Farm app shell.
 *
 * Two modes, chosen in the sidebar:
 *   All Brands  Overview of every brand, plus every post ever made.
 *   One brand   That brand's own workspace: Dashboard, Calendar, Queue,
 *               Review, Upload, History, Insights and Schedule. Everything on
 *               screen is about the selected brand.
 *
 * The post viewer, the "when should this go out" dialog (Post Now, pick a
 * date, regular schedule) and the New Post dialog live here so every screen
 * opens the same ones. `version` bumps after any change so open screens
 * reload their data.
 *
 * Path: src/app/page.js
 */

import { useCallback, useEffect, useState } from 'react';
import { Btn, Icon, Overlays, toast } from '@/components/ui';
import { describeCadence } from '@/lib/content-farm/cadence';
import { api, LivePill, PostViewer, fmtTime, relativeDay, tzOf } from '@/components/farm/shared';
import OverviewView from '@/components/farm/OverviewView';
import BrandDashboard from '@/components/farm/BrandDashboard';
import CalendarView from '@/components/farm/CalendarView';
import QueueView from '@/components/farm/QueueView';
import ReviewView from '@/components/farm/ReviewView';
import UploadView from '@/components/farm/UploadView';
import HistoryView from '@/components/farm/HistoryView';
import InsightsView from '@/components/farm/InsightsView';
import SettingsView from '@/components/farm/SettingsView';
import ScheduleDialog from '@/components/farm/ScheduleDialog';
import QuickPostDialog from '@/components/farm/QuickPostDialog';

const BRAND_TABS = [
  { id: 'dashboard', label: 'Dashboard', icon: 'home' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'queue', label: 'Queue', icon: 'list' },
  { id: 'review', label: 'Review', icon: 'check' },
  { id: 'upload', label: 'Upload Batch', icon: 'upload' },
  { id: 'history', label: 'Post History', icon: 'history' },
  { id: 'insights', label: 'Insights', icon: 'chart' },
  { id: 'settings', label: 'Posting Schedule', icon: 'clock' },
];
const ALL_TABS = [
  { id: 'overview', label: 'Overview', icon: 'grid' },
  { id: 'history', label: 'All Posts', icon: 'history' },
];

function shortDay(iso, tz) {
  const r = relativeDay(iso, tz);
  if (r === 'Today' || r === 'Tomorrow') return r.toLowerCase();
  return new Date(iso).toLocaleDateString('en-US', { timeZone: tz, weekday: 'short' });
}

function readPref(key, fallback) {
  try { return window.localStorage.getItem(key) || fallback; } catch { return fallback; }
}
function writePref(key, value) {
  try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

export default function SocialMediaFarm() {
  const [biz, setBiz] = useState([]);
  const [scope, setScope] = useState('all');
  const [tab, setTab] = useState('overview');
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [version, setVersion] = useState(0);
  const [viewPost, setViewPost] = useState(null);
  const [scheduling, setScheduling] = useState(null);
  const [quickPost, setQuickPost] = useState(null);

  const refreshBiz = useCallback(async () => {
    try {
      const d = await api('/api/businesses');
      setBiz(d.businesses || []);
      setLoadError(null);
      return d.businesses || [];
    } catch (e) { setLoadError(e.message); return []; }
  }, []);

  useEffect(() => {
    refreshBiz().then(list => {
      const savedScope = readPref('cf.scope', 'all');
      const savedTab = readPref('cf.tab', '');
      if (savedScope !== 'all' && list.some(b => b.id === savedScope)) {
        setScope(savedScope);
        setTab(BRAND_TABS.some(t => t.id === savedTab) ? savedTab : 'dashboard');
      } else {
        setScope('all');
        setTab(ALL_TABS.some(t => t.id === savedTab) ? savedTab : 'overview');
      }
    }).finally(() => setReady(true));
    const t = setInterval(refreshBiz, 60000);
    return () => clearInterval(t);
  }, [refreshBiz]);

  const go = (nextScope, nextTab) => {
    setScope(nextScope);
    setTab(nextTab);
    writePref('cf.scope', nextScope);
    writePref('cf.tab', nextTab);
  };
  const openBrand = (id, t = 'dashboard') => go(id, BRAND_TABS.some(x => x.id === t) ? t : 'dashboard');
  const setBrandTab = (t) => go(scope, t);

  const changed = useCallback(async () => { setVersion(v => v + 1); await refreshBiz(); }, [refreshBiz]);

  const bizById = Object.fromEntries(biz.map(x => [x.id, x]));
  const b = scope !== 'all' ? bizById[scope] : null;

  const openPost = (p) => setViewPost(p);
  const schedulePost = (p, mode = 'pick', at = null) => { setViewPost(null); setScheduling({ post: p, mode, at }); };
  const newPost = (at = null) => setQuickPost({ at });

  if (!ready) return <div style={{ height: '100vh', display: 'grid', placeItems: 'center' }}><div className="cf-spinner" /></div>;

  const tabs = b ? BRAND_TABS : ALL_TABS;
  const reviewCount = b?.stats?.needs_review || 0;
  const s = b?.stats || {};

  return (
    <div className="cf-app">
      <aside className="cf-side">
        <div className="cf-brand">
          <div className="cf-brand-mark"><Icon name="bolt" size={16} stroke={2.4} /></div>
          <div><div className="cf-brand-name">Social Media Farm</div><div className="cf-brand-sub">Automated Posting</div></div>
        </div>

        <nav className="cf-nav">
          <button className={`cf-nav-item ${scope === 'all' ? 'is-active' : ''}`} onClick={() => go('all', 'overview')}>
            <Icon name="grid" size={16} />All Brands
          </button>
        </nav>

        <div className="cf-side-label">Brands</div>
        <div className="cf-bizlist">
          {biz.map(x => {
            const live = x.auto_post === true;
            const st = x.stats || {};
            const attention = (st.needs_review || 0) + (st.failed || 0);
            return (
              <button key={x.id} className={`cf-biz ${x.id === scope ? 'is-active' : ''}`} onClick={() => openBrand(x.id, x.id === scope ? tab : 'dashboard')}>
                <span className="cf-biz-dot" style={{ background: x.primary_color || 'var(--cyan)', opacity: live ? 1 : 0.45 }} />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <div className="cf-biz-name">{x.name}</div>
                  <div className="cf-biz-meta">
                    {live ? 'Live' : 'Paused'}
                    {st.next_post_at ? ` · next ${shortDay(st.next_post_at, tzOf(x))}` : ''}
                  </div>
                </span>
                {attention > 0 && <span className="cf-nav-badge" style={st.failed ? { background: 'var(--red-dim)', color: 'var(--red)' } : undefined}>{attention}</span>}
              </button>
            );
          })}
        </div>
      </aside>

      <main className="cf-main">
        <div className="cf-top">
          <header className="cf-header">
            <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 12 }}>
              {b && <span className="cf-biz-dot" style={{ background: b.primary_color || 'var(--cyan)', width: 14, height: 14 }} />}
              <div style={{ minWidth: 0 }}>
                <h1 className="cf-title">{b ? b.name : 'All Brands'}</h1>
                <div className="cf-subtitle">
                  {b
                    ? <>{describeCadence(b).text}{s.next_post_at ? ` · next post ${relativeDay(s.next_post_at, tzOf(b))} at ${fmtTime(s.next_post_at, tzOf(b))}` : ''}</>
                    : `${biz.length} brands · ${biz.filter(x => x.auto_post === true).length} live`}
                </div>
              </div>
            </div>
            <div className="cf-header-actions">
              {b && <LivePill business={b} />}
              {b && <Btn size="sm" onClick={() => setBrandTab('settings')}><Icon name="clock" size={14} />Change Schedule</Btn>}
              {b && <Btn size="sm" variant="primary" onClick={() => newPost()}><Icon name="plus" size={14} />New Post</Btn>}
              {!b && <Btn size="sm" variant="ghost" icon onClick={() => changed().then(() => toast('Refreshed', 'success'))} title="Refresh"><Icon name="refresh" size={14} /></Btn>}
            </div>
          </header>
          <nav className="cf-tabs">
            {tabs.map(t => (
              <button key={t.id} className={`cf-tab ${tab === t.id ? 'is-active' : ''}`} onClick={() => (b ? setBrandTab(t.id) : go('all', t.id))}>
                <Icon name={t.icon} size={15} />{t.label}
                {t.id === 'review' && reviewCount > 0 && <span className="cf-nav-badge">{reviewCount}</span>}
              </button>
            ))}
          </nav>
        </div>

        <div className="cf-content" key={`${scope}:${tab}`}>
          {loadError && <div className="cf-banner is-danger"><Icon name="alert" size={16} /><span className="cf-banner-text">Could not load brands: {loadError}</span><Btn size="sm" onClick={refreshBiz}>Retry</Btn></div>}
          {!biz.length && !loadError && <div className="cf-empty"><div className="cf-empty-title">No Brands Yet</div>Add a row to cf_businesses to get started.</div>}

          {!b && biz.length > 0 && (
            <>
              {tab === 'overview' && <OverviewView biz={biz} onOpenBiz={openBrand} />}
              {tab === 'history' && <HistoryView biz={biz} initialScope="all" openPost={openPost} version={version} />}
            </>
          )}

          {b && (
            <>
              {tab === 'dashboard' && <BrandDashboard b={b} version={version} refreshBiz={refreshBiz} onNavigate={setBrandTab} openPost={openPost} schedulePost={schedulePost} newPost={newPost} />}
              {tab === 'calendar' && <CalendarView b={b} version={version} openPost={openPost} schedulePost={schedulePost} newPost={newPost} />}
              {tab === 'queue' && <QueueView b={b} version={version} refreshBiz={refreshBiz} onNavigate={setBrandTab} openPost={openPost} schedulePost={schedulePost} />}
              {tab === 'review' && <ReviewView b={b} refreshBiz={refreshBiz} onNavigate={setBrandTab} />}
              {tab === 'upload' && <UploadView b={b} refreshBiz={refreshBiz} onNavigate={setBrandTab} />}
              {tab === 'history' && <HistoryView biz={biz} initialScope={b.id} lockScope openPost={openPost} version={version} />}
              {tab === 'insights' && <InsightsView b={b} />}
              {tab === 'settings' && <SettingsView b={b} onSaved={changed} />}
            </>
          )}
        </div>
      </main>

      {viewPost && (
        <PostViewer
          post={viewPost}
          business={bizById[viewPost.business_id]}
          onClose={() => setViewPost(null)}
          onChanged={(next) => { setViewPost(next); setVersion(v => v + 1); }}
          onSchedule={(p, mode) => schedulePost(p, mode)}
        />
      )}
      {scheduling && (
        <ScheduleDialog
          post={scheduling.post}
          business={bizById[scheduling.post.business_id]}
          initialMode={scheduling.mode}
          initialAt={scheduling.at}
          onClose={() => setScheduling(null)}
          onDone={changed}
        />
      )}
      {quickPost && b && (
        <QuickPostDialog business={b} initialAt={quickPost.at} onClose={() => setQuickPost(null)} onDone={changed} />
      )}

      <Overlays />
    </div>
  );
}
