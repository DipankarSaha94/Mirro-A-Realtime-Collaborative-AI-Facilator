const $ = selector => document.querySelector(selector);
const roles = ['editor','commenter','viewer'];
const capitalize = text => text[0].toUpperCase() + text.slice(1);

function element(parent,tag,text,cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
}
function button(parent,text,click,cls) {
    const node = element(parent,'button',text,cls);
    node.type = 'button';
    node.onclick = click;
    return node;
}
function input(parent,placeholder,type='text') {
    const node = element(parent,'input');
    node.type = type;
    node.placeholder = placeholder;
    node.setAttribute('aria-label',placeholder);
    node.required = true;
    return node;
}
function select(parent,value='editor') {
    const node = element(parent,'select');
    node.setAttribute('aria-label','Role');
    for (const role of roles) node.add(new Option(capitalize(role),role));
    node.value = value;
    return node;
}
function dialog(title,subtitle) {
    const modal = $('#manage');
    modal.replaceChildren();
    const close = button(modal,'×',()=>modal.close(),'dismiss');
    close.setAttribute('aria-label','Close');
    element(modal,'h2',title);
    element(modal,'p',subtitle);
    if (!modal.open) modal.showModal();
    return modal;
}
function report(modal,text,error=false) {
    let status = modal.querySelector('.feedback');
    if (!status) status = element(modal,'p','','feedback');
    status.role = 'status';
    status.textContent = text;
    status.classList.toggle('error',error);
}
function submit(parent,text) {
    const node = element(parent,'button',text,'primary');
    node.type = 'submit';
    return node;
}

export async function manage(api,{board,wid,title,owner}) {
    const path = board ? '/api/boards/'+board+'/members' : '/api/workspaces/'+wid+'/members';
    const modal = dialog('Manage members',title);
    const form = element(modal,'form',null,'invite');
    const name = input(form,'Registered username');
    const role = select(form);
    submit(form,'Add member');
    element(modal,'small',board
        ? 'Board roles override workspace roles. Removing an override restores workspace access.'
        : 'Applies to all current and future boards here. Direct board roles and guest links stay separate.');
    const list = element(modal,'div',null,'memberList');
    async function update(body,success) {
        try {
            await api(path,body);
            await refresh();
            report(modal,success);
            return true;
        } catch (error) {
            report(modal,error.message,true);
            return false;
        }
    }
    form.onsubmit = async e => {
        e.preventDefault();
        const user = name.value.trim();
        if (user === owner) return report(modal,'The owner already has full access.',true);
        if (await update({name:user,role:role.value},'Saved access for '+user)) name.value = '';
    };
    async function refresh() {
        const rows = await api(path);
        list.replaceChildren();
        const top = element(list,'div',null,'member');
        element(top,'b',owner);
        element(top,'small','Owner');
        for (const m of rows) {
            const row = element(list,'div',null,'member');
            const label = element(row,'div');
            element(label,'b',m.name);
            const link = m.source === 'link';
            const inherited = m.source === 'workspace';
            element(label,'small',link?'Guest link':inherited?'Workspace access':board?'Board access':'Workspace access');
            const target = link ? {member:m.member} : {name:m.name};
            const picker = select(row,m.role);
            picker.setAttribute('aria-label','Role for '+m.name);
            picker.onchange = async () => {
                picker.disabled = true;
                if (!await update({...target,role:picker.value},'Role updated')) {
                    picker.disabled = false;
                    picker.value = m.role;
                }
            };
            if (inherited) element(row,'small','Inherited');
            else if (m.inheritedRole) button(row,'Reset to '+m.inheritedRole,
                ()=>update({...target,role:null},'Workspace access restored'));
            else button(row,link?'Revoke':'Remove',async()=>{
                if (confirm((link?'Revoke this link for ':'Remove direct access for ')+m.name+'?'))
                    await update({...target,role:null},link?'Link revoked':'Direct access removed');
            },'danger');
        }
    }
    try { await refresh(); } catch (error) { report(modal,error.message,true); }
    name.focus();
}

export async function dashboard(api,notify) {
    const root = $('#library');
    const tabs = ['My boards','Shared with me','My workspaces'];
    let current = tabs[0], filter;
    let data;
    async function refresh() {
        data = await api('/api/dashboard');
        render();
    }
    function createBoard(space) {
        const modal = dialog('New board','Choose one of your workspaces or type a new name.');
        const form = element(modal,'form');
        const title = input(form,'Board name');
        title.maxLength = 120;
        const field = input(form,'Workspace');
        field.maxLength = 80;
        field.value = space || 'Personal';
        const options = element(form,'datalist');
        options.id = 'spaceOptions';
        field.setAttribute('list',options.id);
        for (const s of data.spaces.filter(s=>s.role==='owner')) options.append(new Option(s.space,s.space));
        submit(form,'Create board');
        form.onsubmit = async e => {
            e.preventDefault();
            if (!title.value.trim() || !field.value.trim()) return report(modal,'Enter a board and workspace name.',true);
            try {
                const result = await api('/api/boards',{title:title.value,space:field.value});
                location.hash = result.board_id;
                location.reload();
            } catch (error) { report(modal,error.message,true); }
        };
        title.focus();
    }
    function createWorkspace() {
        const modal = dialog('New workspace','Group boards and give teammates access together.');
        const form = element(modal,'form');
        const field = input(form,'Workspace name');
        field.maxLength = 80;
        submit(form,'Create workspace');
        form.onsubmit = async e => {
            e.preventDefault();
            try {
                await api('/api/workspaces',{space:field.value});
                modal.close();
                await refresh();
            } catch (error) { report(modal,error.message,true); }
        };
        field.focus();
    }
    function settings() {
        const modal = dialog('Account settings',data.name+' · Session expires '+new Date(data.expires).toLocaleString());
        const form = element(modal,'form');
        const current = input(form,'Current password','password');
        current.autocomplete = 'current-password';
        const next = input(form,'New password · 8+ characters','password');
        next.minLength = 8;
        next.autocomplete = 'new-password';
        const confirm = input(form,'Confirm new password','password');
        confirm.autocomplete = 'new-password';
        submit(form,'Change password');
        form.onsubmit = async e => {
            e.preventDefault();
            if (next.value !== confirm.value) return report(modal,'New passwords do not match.',true);
            try {
                await api('/api/password',{current:current.value,password:next.value});
                form.reset();
                report(modal,'Password changed. Other sessions were signed out.');
            } catch (error) { report(modal,'Check your current password and try again.',true); }
        };
    }
    function render() {
        root.replaceChildren();
        const bar = element(root,'div',null,'dashBar');
        const brand = element(bar,'div',null,'brand');
        element(brand,'b','〽');
        brand.append('mirro');
        element(bar,'span',data.name,'identity');
        button(bar,'Account settings',settings);
        button(bar,'Sign out',async()=>{
            await api('/api/logout',{});
            delete localStorage.session;
            location.replace('/');
        }).id = 'logout';
        const body = element(root,'div',null,'dashBody');
        const navigation = element(body,'div',null,'tabs');
        for (const tab of tabs) button(navigation,tab,()=>{
            filter = null;
            current = tab;
            refresh();
        },current === tab && !filter?'active':'');
        const heading = element(body,'div',null,'heading');
        element(heading,'h2',filter?.space || current);
        const spaces = current === tabs[2] && !filter;
        if (spaces) button(heading,'＋ New workspace',createWorkspace,'primary');
        else if (!filter || filter.role === 'owner')
            button(heading,'＋ New board',()=>createBoard(filter?.space),'primary').id = 'newBoard';
        const grid = element(body,'div',null,'boardGrid');
        const rows = spaces ? data.spaces : data.boards.filter(b=>filter ? b.wid===filter.wid :
            current === tabs[0] ? b.role==='owner' : b.role!=='owner');
        if (!rows.length) {
            element(body,'p',spaces?'Create a workspace to share a collection of boards.':current===tabs[1]?
                'Boards shared with your username will appear here.':'Create your first board to start collaborating.','empty');
        }
        rows.forEach((row,i)=>{
            const card = element(grid,'div',null,'boardCard');
            card.style.setProperty('--accent',['#ffe18c','#cabaff','#a9e9cb','#ffbda8'][i%4]);
            const open = button(card,'',()=>{
                if (spaces) { filter = row; render(); }
                else { location.hash = row.id; location.reload(); }
            },'openCard');
            element(open,'small',spaces?'Workspace':row.space);
            element(open,'b',spaces?row.space:row.title);
            const bottom = element(card,'div');
            element(bottom,'small',row.role==='owner'?'Owner':capitalize(row.role)+' · '+row.owner);
            if (row.role==='owner') button(bottom,'Manage members',()=>manage(api,{
                board:row.id,wid:row.wid,title:row.title || row.space,owner:data.name
            }));
        });
    }
    $('#home').hidden = true;
    root.hidden = false;
    await refresh();
    window.addEventListener('focus',()=>{ if (!$('#manage').open) refresh().catch(e=>notify(e.message)); });
}
