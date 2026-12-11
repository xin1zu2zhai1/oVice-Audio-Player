import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyState, isNewer, sameVersion, sameContent, buildOrder, seededShuffle, nextSeed,
    advanceOnEnd, actPlay, actPause, actSeek, actSelect, actNext, actPrev, actAdd, actRemove,
    actShuffle, actRepeat, actRate, sanitizeState, safeUrl, titleFromUrl, parsePlaylist,
    stateFromPlaylist, pickLeader, canControl, MAX_QUEUE, normalizeEmail, parseSettings, MAX_OPERATORS,
} from '../js/sync.js';

const track = (n) => ({ title: `曲${n}`, url: `https://example.com/music/${n}.mp3` });
const stateWith = (n, extra = {}) => ({ ...stateFromPlaylist(Array.from({ length: n }, (_, i) => track(i))), ...extra });

test('版の比較: v が大きい方、同じ v なら by が大きい方が新しい', () => {
    const a = { v: 2, by: '1001' };
    assert.equal(isNewer({ v: 3, by: '1000' }, a), true);
    assert.equal(isNewer({ v: 2, by: '1002' }, a), true);
    assert.equal(isNewer({ v: 2, by: '1000' }, a), false);
    assert.equal(isNewer({ v: 2, by: '1001' }, a), false);
    assert.equal(sameVersion({ v: 2, by: '1001' }, a), true);
});

test('同時に操作しても、全員が同じ版に落ち着く', () => {
    const base = stateWith(3);
    const fromA = actPlay(base, 'A', 0);
    const fromB = actNext(base, 'B');
    // A は B の版を受け取ると乗り換え、B は A の版を受け取っても乗り換えない
    assert.equal(isNewer(fromB, fromA), true);
    assert.equal(isNewer(fromA, fromB), false);
});

test('決まった種なら、誰が計算しても同じシャッフルになる', () => {
    const list = [0, 1, 2, 3, 4, 5, 6, 7];
    assert.deepEqual(seededShuffle(list, 42), seededShuffle(list, 42));
    assert.notDeepEqual(seededShuffle(list, 42), list);
    assert.deepEqual([...seededShuffle(list, 7)].sort(), list);
    const order = buildOrder(6, true, 99, 3);
    assert.equal(order[0], 3);
    assert.deepEqual([...order].sort(), [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(buildOrder(4, false, 5, 2), [0, 1, 2, 3]);
    assert.notEqual(nextSeed(1), 1);
});

test('曲の終わり: 次の曲へ進み、最後は全曲リピートで先頭に戻る', () => {
    let s = stateWith(3, { playing: true, cur: 0, pos: 100 });
    s = advanceOnEnd(s);
    assert.deepEqual([s.cur, s.playing, s.pos], [1, true, 0]);
    s = advanceOnEnd(advanceOnEnd(s));
    assert.deepEqual([s.cur, s.playing], [0, true]);
});

test('曲の終わり: リピートなしは最後で止まり、先頭が再生待ちになる', () => {
    const s = advanceOnEnd(stateWith(3, { playing: true, cur: 2, repeat: 'off' }));
    assert.deepEqual([s.cur, s.playing, s.pos], [0, false, 0]);
});

test('曲の終わり: 1曲リピートは同じ曲の頭から', () => {
    const s = advanceOnEnd(stateWith(3, { playing: true, cur: 1, pos: 50, repeat: 'one' }));
    assert.deepEqual([s.cur, s.playing, s.pos], [1, true, 0]);
});

test('曲の終わりで混ぜ直しても、全員が同じ順番になる（版は変わらない）', () => {
    const base = actShuffle(stateWith(5, { playing: true }), 'A', 0);
    const last = { ...base, cur: base.order[4] };
    const x = advanceOnEnd(last);
    const y = advanceOnEnd(last);
    assert.deepEqual(x.order, y.order);
    assert.equal(x.cur, y.cur);
    assert.equal(x.cur, x.order[1]);
    assert.equal(x.order[0], last.cur);
    assert.equal(x.v, last.v);
    assert.notEqual(x.seed, last.seed);
});

test('操作: 再生・停止・移動は版を 1 進め、位置を持つ', () => {
    const s0 = stateWith(2);
    const s1 = actPlay(s0, 'A', 0);
    assert.deepEqual([s1.v, s1.by, s1.playing, s1.cur], [1, 'A', true, 0]);
    const s2 = actPause(s1, 'B', 12.5);
    assert.deepEqual([s2.v, s2.by, s2.playing, s2.pos], [2, 'B', false, 12.5]);
    const s3 = actSeek(s2, 'A', 30);
    assert.deepEqual([s3.v, s3.pos, s3.playing], [3, 30, false]);
    assert.equal(actPlay(emptyState(), 'A', 0), null);
});

test('操作: 曲を選ぶ・次へ・前へ', () => {
    const s = stateWith(3);
    assert.deepEqual([actSelect(s, 'A', 2).cur, actSelect(s, 'A', 2).playing], [2, true]);
    assert.equal(actSelect(s, 'A', 5), null);
    assert.equal(actNext(s, 'A').cur, 1);
    assert.equal(actPrev(s, 'A').cur, 2);
});

test('操作: 追加と削除でキューと再生順がそろう', () => {
    let s = actAdd(stateWith(2, { cur: 1, playing: true }), 'A', [track(9)]);
    assert.equal(s.queue.length, 3);
    assert.deepEqual(s.order, [0, 1, 2]);
    s = actRemove(s, 'A', 0, 5);
    assert.deepEqual(s.queue.map(t => t.title), ['曲1', '曲9']);
    assert.deepEqual([s.cur, s.pos, s.playing], [0, 5, true]);
    // 再生中の曲を消すと次の曲へ（再生は続ける）
    s = actRemove(s, 'A', 0, 5);
    assert.deepEqual([s.queue.length, s.cur, s.pos, s.playing], [1, 0, 0, true]);
    s = actRemove(s, 'A', 0, 0);
    assert.deepEqual([s.queue.length, s.cur, s.playing], [0, -1, false]);
    // 空のキューに足すと、先頭が再生待ちになる
    s = actAdd(s, 'A', [track(1)]);
    assert.deepEqual([s.cur, s.playing], [0, false]);
});

test('操作: シャッフル中の追加は、いまの曲より後ろに入る', () => {
    const s = actShuffle(stateWith(4, { cur: 2 }), 'A', 0);
    const added = actAdd(s, 'A', [track(8), track(9)], () => 0.999);
    assert.equal(added.order.length, 6);
    assert.ok(added.order.indexOf(4) > added.order.indexOf(2));
    assert.ok(added.order.indexOf(5) > added.order.indexOf(2));
});

test('操作: リピートの切り替えと速度', () => {
    const s = stateWith(1);
    assert.equal(actRepeat(s, 'A', 0).repeat, 'one');
    assert.equal(actRepeat(actRepeat(s, 'A', 0), 'A', 0).repeat, 'off');
    assert.equal(actRate(s, 'A', 1.5, 0).rate, 1.5);
    assert.equal(actRate(s, 'A', 9, 0).rate, 2);
    assert.equal(actRate(s, 'A', 1, 0), null);
});

test('受け取った状態の検査: 形が違うもの・危ない URL ははねる', () => {
    const good = actPlay(stateWith(2), '1001', 0);
    assert.deepEqual(sanitizeState(JSON.parse(JSON.stringify(good))), good);
    assert.equal(sanitizeState(null), null);
    assert.equal(sanitizeState({ ...good, v: -1 }), null);
    assert.equal(sanitizeState({ ...good, queue: [{ title: 'x', url: 'javascript:alert(1)' }] }), null);
    assert.equal(sanitizeState({ ...good, queue: new Array(MAX_QUEUE + 1).fill(track(1)) }), null);
    const fixed = sanitizeState({ ...good, order: [0, 0], cur: 7, rate: 99, repeat: 'x', playing: 'yes' });
    assert.deepEqual(fixed.order, [0, 1]);
    assert.equal(fixed.cur, 0);
    assert.equal(fixed.rate, 2);
    assert.equal(fixed.repeat, 'all');
    assert.equal(fixed.playing, false);
});

test('URL と曲名', () => {
    assert.equal(safeUrl('https://a.example/x.mp3'), 'https://a.example/x.mp3');
    assert.equal(safeUrl('demo.mp3', 'https://u.github.io/ovice-BGM/music/playlist.json'), 'https://u.github.io/ovice-BGM/music/demo.mp3');
    assert.equal(safeUrl('data:audio/mp3;base64,AAAA'), null);
    assert.equal(safeUrl('not a url'), null);
    assert.equal(titleFromUrl('https://a.example/music/%E6%9B%B2.mp3'), '曲.mp3');
});

test('プレイリスト: 文字列・file・url の書き方を受け付ける', () => {
    const base = 'https://u.github.io/ovice-BGM/music/playlist.json';
    const tracks = parsePlaylist({
        tracks: ['a.mp3', { file: 'b.mp3', title: '  B  ' }, { url: 'https://cdn.example/c.mp3' }, { file: 'javascript:x' }, 42],
    }, base);
    assert.deepEqual(tracks, [
        { title: 'a.mp3', url: 'https://u.github.io/ovice-BGM/music/a.mp3' },
        { title: 'B', url: 'https://u.github.io/ovice-BGM/music/b.mp3' },
        { title: 'c.mp3', url: 'https://cdn.example/c.mp3' },
    ]);
    assert.equal(parsePlaylist(['x.mp3'], base).length, 1);
    assert.deepEqual(parsePlaylist({}, base), []);
    const s = stateFromPlaylist(tracks);
    assert.deepEqual([s.v, s.cur, s.playing, s.order], [0, 0, false, [0, 1, 2]]);
});

test('同じ版の中身の比較', () => {
    const s = stateWith(2, { playing: true });
    assert.equal(sameContent(s, { ...s, pos: 99 }), true);
    assert.equal(sameContent(s, { ...s, cur: 1 }), false);
    assert.equal(sameContent(s, { ...s, queue: [track(0), track(5)] }), false);
});

test('まとめ役と操作できる人', () => {
    const p = (id, extra = {}) => ({ id, isHost: false, isVisitor: false, objectType: 'static', status: 'subscribed', ...extra });
    assert.equal(pickLeader([p('1003'), p('1001'), p('1002')]), '1001');
    assert.equal(pickLeader([p('1003'), p('1001', { isHost: true, objectType: 'dynamic' })]), '1001');
    assert.equal(pickLeader([]), null);

    const list = [p('1'), p('2', { status: 'joined' })];
    assert.equal(canControl(list[0], list), false);       // 近くにいるだけ
    assert.equal(canControl(list[1], list), true);        // つながっている
    assert.equal(canControl(p('3', { status: 'joined', isVisitor: true }), list), false); // ゲスト
    const dyn = [p('1', { isHost: true, objectType: 'dynamic' }), p('2', { status: 'joined', objectType: 'dynamic' })];
    assert.equal(canControl(dyn[0], dyn), true);          // 持ち主
    assert.equal(canControl(dyn[1], dyn), false);         // 持ち主以外
});

test('メールの一覧があれば、一覧に載っている人だけが操作できる', () => {
    const p = (id, extra = {}) => ({ id, email: null, isHost: false, isVisitor: false, objectType: 'static', status: 'subscribed', ...extra });
    const ops = ['admin@example.com'];
    const list = [p('1'), p('2')];
    // 一覧に載っていれば、近くにいるだけでも操作できる（大文字・小文字は区別しない）
    assert.equal(canControl(p('1', { email: ' Admin@Example.com ' }), list, ops), true);
    // 載っていなければ、つながっていても操作できない
    assert.equal(canControl(p('2', { email: 'member@example.com', status: 'joined' }), list, ops), false);
    // メールが届いていなければ操作できない
    assert.equal(canControl(p('3', { status: 'joined' }), list, ops), false);
    // 動的オブジェクトの持ち主でも、載っていなければ操作できない
    const dyn = [p('1', { isHost: true, objectType: 'dynamic', email: 'owner@example.com' })];
    assert.equal(canControl(dyn[0], dyn, ops), false);
    // 一覧が空なら、ふつうの決まり
    assert.equal(canControl(p('2', { status: 'joined' }), list, []), true);
});

test('設定の読み取り: メールの形をしたものだけを、重複なく小文字でそろえる', () => {
    assert.deepEqual(parseSettings({ operators: [' A@Example.com', 'a@example.com', 'b@example.org', 'not-an-email', 42, null, 'x y@z.com'] }),
        { operators: ['a@example.com', 'b@example.org'] });
    assert.deepEqual(parseSettings({}), { operators: [] });
    assert.deepEqual(parseSettings(null), { operators: [] });
    assert.deepEqual(parseSettings({ operators: 'a@example.com' }), { operators: [] });
    const many = Array.from({ length: MAX_OPERATORS + 10 }, (_, i) => `u${i}@example.com`);
    assert.equal(parseSettings({ operators: many }).operators.length, MAX_OPERATORS);
    assert.equal(normalizeEmail('User@Example.COM'), 'user@example.com');
    assert.equal(normalizeEmail('@example.com'), null);
    assert.equal(normalizeEmail(undefined), null);
});
