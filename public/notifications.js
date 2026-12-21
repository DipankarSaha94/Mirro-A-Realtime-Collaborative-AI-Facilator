export function createInbox(name, api, openThread) {
    const bell = document.createElement('button');
    bell.id = 'bell';
    bell.title = 'Notifications';
    bell.setAttribute('aria-controls', 'inbox');
    bell.innerHTML = `<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M5 10a7 7 0 0 1 14 0c0 4 2 5 2 7H3c0-2 2-3 2-7ZM10 21q2 2 4 0"/></svg><span hidden></span>`;
    document.querySelector('#history').before(bell);
    const badge = bell.querySelector('span');
    const dropdown = document.createElement('section');
    dropdown.id = 'inbox';
    dropdown.setAttribute('aria-label', 'Notifications');
    dropdown.innerHTML = `<div><b>Notifications</b><button>Mark all as read</button></div><div id="entries"></div>`;
    const all = dropdown.querySelector('button');
    const entries = dropdown.querySelector('#entries');
    const alerts = document.createElement('div');
    alerts.id = 'alerts';
    alerts.setAttribute('aria-live', 'polite');
    document.querySelector('#studio').append(dropdown, alerts);
    let items = [];

    function toggle(open) {
        dropdown.hidden = !open;
        bell.setAttribute('aria-expanded', String(open));
    }
    toggle(false);
    bell.onclick = () => toggle(dropdown.hidden);
    document.addEventListener('pointerdown', event => {
        if (!dropdown.contains(event.target) && !bell.contains(event.target)) toggle(false);
    });
    document.addEventListener('keydown', event => {
        if (!dropdown.hidden && event.key === 'Escape') {
            toggle(false);
            bell.focus();
        }
    });

    function mark(ids) {
        const read = new Set(ids);
        for (const item of items) if (read.has(item.id)) item.seen = true;
        for (const alert of [...alerts.children]) if (read.has(alert.dataset.id)) alert.remove();
        render();
    }
    async function save(ids) {
        if (!ids.length) return;
        await api('/notifications/read', { ids });
        mark(ids);
    }
    all.onclick = () => save(items.filter(item => !item.seen).map(item => item.id));

    function entry(item, popup) {
        const mentioned = item.text.match(/@[\w-]+/g)?.some(word => word.toLowerCase() === '@' + name.toLowerCase());
        const button = document.createElement('button');
        button.className = 'notice' + (item.seen ? '' : ' unread');
        button.dataset.id = item.id;
        const label = document.createElement('b');
        label.textContent = item.author + (mentioned ? ' mentioned you' : ' commented');
        const preview = document.createElement('span');
        preview.textContent = item.text;
        button.append(label, preview);
        if (!popup) {
            const date = document.createElement('small');
            date.textContent = new Date(item.time).toLocaleString();
            button.append(date);
        }
        button.onclick = () => {
            toggle(false);
            openThread(item);
            if (!item.seen) save([item.id]);
        };
        return button;
    }
    function render() {
        const unread = items.filter(item => !item.seen).length;
        badge.hidden = !unread;
        badge.textContent = unread;
        bell.setAttribute('aria-label', 'Notifications, ' + unread + ' unread');
        all.disabled = !unread;
        entries.replaceChildren();
        if (!items.length) {
            const empty = document.createElement('p');
            empty.textContent = 'New comments and mentions will appear here.';
            entries.append(empty);
        }
        for (const item of items) {
            const row = document.createElement('div');
            row.append(entry(item, false));
            if (!item.seen) {
                const read = document.createElement('button');
                read.textContent = 'Mark as read';
                read.onclick = () => save([item.id]);
                row.append(read);
            }
            entries.append(row);
        }
    }
    render();
    return {
        mark,
        load(list) { items = list; render(); },
        receive(comment) {
            items.unshift(comment);
            render();
            const toast = entry(comment, true);
            alerts.prepend(toast);
            while (alerts.childElementCount > 3) alerts.lastChild.remove();
            setTimeout(() => toast.remove(), 6500);
        }
    };
}
