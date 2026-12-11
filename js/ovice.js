// oVice とのやり取り（iframe の postMessage）
//
// - 起動したら ovice_get_participants で自分と周りの人を知る（自分の参加イベントは起動前に出て届かないため）
// - 参加者のイベントのあとと、数秒おきに一覧を取り直す（あとから来た人はイベントなしで現れる）
// - ovice_broadcast_message / ovice_emit_message の payload は { event, message }（emit は + to）だけ
// - 届いた ovice_message には送り主が付かないので、必要なら message の中に入れる

const POLL_MS = 5000;
const RATE_WINDOW = 60 * 1000;

export const inOvice = window.parent !== window;

function toParticipant(p, status) {
    return {
        id: String(p.id),
        // メールは、組織のオーナーが許可した場合だけ、自分の分にだけ付いてくる
        email: p.isSelf === true && typeof p.email === 'string' ? p.email : null,
        name: typeof p.name === 'string' ? p.name : '',
        objectId: p.objectId != null ? String(p.objectId) : '',
        objectType: p.objectType,
        isHost: p.isHost === true,
        isSelf: p.isSelf === true,
        isVisitor: p.isVisitor === true,
        status,
    };
}

export function createOviceClient({ onParticipants, onMessage }) {
    let participants = [];
    let self = null;
    let refreshTimer = null;
    const sentAt = []; // 送った時刻（1 分あたりの上限を超えないように数える）

    function post(type, payload) {
        if (!inOvice) return;
        window.parent.postMessage(payload === undefined ? { type } : { type, payload }, '*');
    }

    function requestParticipants() {
        post('ovice_get_participants');
    }

    function scheduleRefresh() {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(requestParticipants, 1000);
    }

    function sentInLastMinute() {
        const now = Date.now();
        while (sentAt.length && now - sentAt[0] > RATE_WINDOW) sentAt.shift();
        return sentAt.length;
    }

    // optional な送信（定期連絡など）は、上限（100 回/分）に近づいたら送らない
    function canSend(optional) {
        return sentInLastMinute() < (optional ? 60 : 95);
    }

    function broadcast(event, message, { optional = false } = {}) {
        if (!inOvice || !canSend(optional)) return false;
        sentAt.push(Date.now());
        post('ovice_broadcast_message', { event, message });
        return true;
    }

    function emit(to, event, message, { optional = false } = {}) {
        if (!inOvice || !canSend(optional)) return false;
        sentAt.push(Date.now());
        post('ovice_emit_message', { event, message, to: String(to) });
        return true;
    }

    function setParticipants(list) {
        participants = list;
        self = list.find(p => p.isSelf) || self;
        onParticipants({ self, participants });
    }

    window.addEventListener('message', (e) => {
        if (e.source !== window.parent) return;
        const data = e.data;
        // JSON-RPC の重複通知（type がない）や、oVice 以外のメッセージは無視する
        if (!data || typeof data.type !== 'string' || !data.type.startsWith('ovice_')) return;
        const { type, payload } = data;
        switch (type) {
            case 'ovice_participants':
                if (Array.isArray(payload)) {
                    setParticipants(payload.filter(p => p && p.id != null)
                        .map(p => toParticipant(p, p.status === 'joined' ? 'joined' : 'subscribed')));
                }
                break;
            case 'ovice_participant_joined':
            case 'ovice_participant_left':
            case 'ovice_participant_subscribed':
            case 'ovice_participant_unsubscribed': {
                // イベントには status がないので、種類から決める。自分の状態だけはすぐ反映する
                if (payload && payload.isSelf && self && String(payload.id) === self.id) {
                    const status = type === 'ovice_participant_joined' ? 'joined'
                        : type === 'ovice_participant_unsubscribed' ? 'unsubscribed' : 'subscribed';
                    self = { ...self, status };
                    setParticipants(participants.map(p => (p.id === self.id ? self : p)));
                }
                scheduleRefresh();
                break;
            }
            case 'ovice_message':
                if (payload && typeof payload.event === 'string') onMessage(payload.event, payload.message);
                break;
            case 'ovice_errors':
                console.warn('oVice がメッセージを受け付けませんでした:', payload);
                break;
            default:
                break;
        }
    });

    if (inOvice) {
        requestParticipants();
        setInterval(requestParticipants, POLL_MS);
    }

    return {
        broadcast,
        emit,
        requestParticipants,
        get self() { return self; },
        get participants() { return participants; },
    };
}
