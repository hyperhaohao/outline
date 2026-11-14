require('/opt/outline/build/server/scripts/bootstrap');
const {sequelize}=require('/opt/outline/build/server/storage/database');
const {Team,User,AuthenticationProvider,Collection,Document,Share,UserMembership,Group,GroupUser,GroupMembership}=require('/opt/outline/build/server/models');
const {parser}=require('/opt/outline/build/server/editor');
const {DocumentPermission,CollectionPermission}=require('/opt/outline/build/shared/types');
const {loadAuthorizedNavigation}=require('/opt/outline/build/server/commands/authorizedNavigation');
const assert=require('node:assert/strict');
let checks=0;
function check(v,label){assert.ok(v,label);checks++;}
(async()=>{
 check(process.env.DATABASE_URL.includes('@outline-document-icons-db:'),'isolated database');
 await sequelize.query('TRUNCATE teams CASCADE');
 const team=await Team.create({name:'RM WIKI 导航隔离验收',subdomain:'navigation-qa',sharing:true});
 const provider=await AuthenticationProvider.create({name:'oidc',providerId:'qa',enabled:true,teamId:team.id});
 async function user(role,name){return User.create({name,email:name+'@navigation.example',teamId:team.id,role,lastActiveAt:new Date(),authentications:[{authenticationProviderId:provider.id,providerId:name}]},{include:'authentications'});}
 const admin=await user('admin','admin');const viewer=await user('viewer','viewer');const other=await user('member','other');const guest=await user('guest','guest');
 const tech=await Collection.create({name:'06 技术中心',teamId:team.id,createdById:admin.id,permission:null,sharing:true,icon:'collection',color:'#2563EB',sort:{field:'index',direction:'asc'}});
 const otherCollection=await Collection.create({name:'07 无权部门',teamId:team.id,createdById:admin.id,permission:null,sharing:true});
 async function doc(title,parent=null,collection=tech,published=true){return Document.create({title,text:'SYNTHETIC_NAV_BODY',content:parser.parse('SYNTHETIC_NAV_BODY').toJSON(),teamId:team.id,collectionId:collection.id,parentDocumentId:parent?.id,createdById:admin.id,lastModifiedById:admin.id,publishedAt:published?new Date():null,editorVersion:'12.0.0'});}
 const home=await doc('00 首页与导航');const management=await doc('01 管理体系');const knowledge=await doc('02 部门知识库');
 const secretParent=await doc('HIDDEN_PARENT_TITLE');const isolatedChild=await doc('授权子文档',secretParent);
 const software=await doc('12 软件知识库');const softwareChild=await doc('软件授权后代',software);
 const co=await doc('99 部门共创区');const cm=await doc('机械',co);const ce=await doc('电气',co);const cs=await doc('软件',co);
 const mechanical=await doc('HIDDEN_MECHANICAL_LIBRARY');const electrical=await doc('HIDDEN_ELECTRICAL_LIBRARY');
 const shareOnly=await doc('HIDDEN_SHARE_ONLY');const elsewhere=await doc('HIDDEN_OTHER_DEPARTMENT',null,otherCollection);
 const draft=await doc('HIDDEN_DRAFT',null,tech,false);
 const nodes=[home,management,knowledge,secretParent,software,co,mechanical,electrical,shareOnly].map(d=>({id:d.id,title:d.title,url:d.path,children:d.id===secretParent.id?[{id:isolatedChild.id,title:isolatedChild.title,url:isolatedChild.path,children:[]}]:d.id===software.id?[{id:softwareChild.id,title:softwareChild.title,url:softwareChild.path,children:[]}]:d.id===co.id?[cm,ce,cs].map(c=>({id:c.id,title:c.title,url:c.path,children:[]})):[]}));
 await tech.update({documentStructure:nodes});
 async function grant(document,actor=viewer){return UserMembership.create({documentId:document.id,userId:actor.id,permission:DocumentPermission.Read,createdById:admin.id});}
 const homeGrant=await grant(home);await grant(management);await grant(knowledge);await grant(software);await grant(isolatedChild);await grant(draft);
 const group=await Group.create({name:'软件与共创组',teamId:team.id,createdById:admin.id});
 const groupUser=await GroupUser.create({groupId:group.id,userId:viewer.id,createdById:admin.id});
 await GroupMembership.create({groupId:group.id,documentId:co.id,permission:DocumentPermission.Read,createdById:admin.id});
 await grant(softwareChild);await grant(software,guest);
 await Share.create({teamId:team.id,userId:admin.id,documentId:shareOnly.id,urlId:'qa-link-only',published:false,audience:'workspace',internalEnabled:true});
 const full=await Collection.create({name:'00 全员集合',teamId:team.id,createdById:admin.id,permission:CollectionPermission.Read,icon:'collection',color:'#2563EB'});const fullDoc=await doc('全员文章',null,full);await grant(fullDoc);await full.update({documentStructure:[{id:fullDoc.id,title:fullDoc.title,url:fullDoc.path,children:[]}]});
 const personal=await Collection.create({name:'其他员工个人区域',teamId:team.id,createdById:other.id,ownerId:other.id,permission:null});const privateDoc=await doc('HIDDEN_PERSONAL',null,personal);await grant(privateDoc);
 async function api(method,actor=viewer,body={}){const r=await fetch('http://127.0.0.1:3000/api/'+method,{method:'POST',headers:{'Content-Type':'application/json',...(actor?{Authorization:'Bearer '+actor.getSessionToken()}: {})},body:JSON.stringify(body)});return {status:r.status,body:await r.json(),cache:r.headers.get('Cache-Control')};}
 let data=await api('navigation.collections');check(data.status===200,'authenticated nav');check(data.cache.includes('no-store'),'private response');check(data.body.data.collections.length===1,'partial collections only');check(data.body.data.collections[0].id===tech.id,'department grouping');check(!data.body.data.collections[0].documents,'root request lazy loads tree');
 data=await api('navigation.collections',viewer,{collectionId:tech.id});let tree=data.body.data.collections[0].documents;const serialized=JSON.stringify(data.body);
 for(const hidden of ['HIDDEN_PARENT_TITLE','HIDDEN_MECHANICAL_LIBRARY','HIDDEN_ELECTRICAL_LIBRARY','HIDDEN_SHARE_ONLY','HIDDEN_OTHER_DEPARTMENT','HIDDEN_DRAFT','HIDDEN_PERSONAL','SYNTHETIC_NAV_BODY'])check(!serialized.includes(hidden),'no leak '+hidden);
 check(tree.map(n=>n.title).join('|')==='00 首页与导航|01 管理体系|02 部门知识库|授权子文档|12 软件知识库|99 部门共创区','visible order and hidden parent promoted');
 check(tree.find(n=>n.id===co.id).children.length===3,'group inherited children');check(tree.find(n=>n.id===software.id).children.length===1,'direct inherited children deduplicated');
 check((await api('navigation.collections',viewer,{collectionId:otherCollection.id})).body.data.collections.length===0,'arbitrary collection denied');
 check((await api('navigation.collections',viewer,{userId:admin.id})).status===400,'cannot select other identity');
 check((await api('navigation.collections',null)).status===401,'anonymous denied');check((await api('navigation.collections',guest)).body.data.enabled===false,'guest legacy path');
 check((await api('collections.documents',viewer,{id:tech.id})).status===403,'full collection tree still denied');
 check((await api('collections.info',viewer,{id:tech.id})).status===403,'collection homepage still denied');
 check((await api('documents.info',viewer,{id:software.id})).status===200,'document reading preserved');
 check((await api('documents.info',viewer,{id:mechanical.id})).status===403,'hidden document still denied');
 check((await api('documents.info',viewer,{id:shareOnly.id})).status===403,'link only does not grant native read');
 check((await api('documents.export',viewer,{id:software.id,format:'markdown'})).status!==200,'no direct export permission added');
 const foreignTeam=await Team.create({name:'其他工作区',subdomain:'foreign-nav'});const foreign=await User.create({name:'foreign',email:'foreign@navigation.example',teamId:foreignTeam.id,role:'member',lastActiveAt:new Date()});
 check((await loadAuthorizedNavigation(foreign,tech.id)).collections.length===0,'cross workspace denied');
 await homeGrant.destroy();check(!JSON.stringify((await api('navigation.collections',viewer,{collectionId:tech.id})).body).includes('00 首页与导航'),'direct revocation immediate');await grant(home);
 await groupUser.destroy();check(!JSON.stringify((await api('navigation.collections',viewer,{collectionId:tech.id})).body).includes('99 部门共创区'),'group exit immediate');await GroupUser.create({groupId:group.id,userId:viewer.id,createdById:admin.id});
 await software.update({archivedAt:new Date()});check(!JSON.stringify((await api('navigation.collections',viewer,{collectionId:tech.id})).body).includes('12 软件知识库'),'archived parent hidden');await software.update({archivedAt:null});
 await isolatedChild.destroy();check(!JSON.stringify((await api('navigation.collections',viewer,{collectionId:tech.id})).body).includes('授权子文档'),'deleted document hidden');await isolatedChild.restore();await grant(isolatedChild);
 await tech.update({archivedAt:new Date()});check((await api('navigation.collections',viewer,{collectionId:tech.id})).body.data.collections.length===0,'archived collection hidden');await tech.update({archivedAt:null});
 process.env.RUIMA_AUTHORIZED_NAVIGATION='false';check((await loadAuthorizedNavigation(viewer)).enabled===false,'rollback feature switch');delete process.env.RUIMA_AUTHORIZED_NAVIGATION;
 const adminResult=await api('navigation.collections',admin);check(adminResult.body.data.collections.length===0,'admin full collections remain original');

 const emojiCollection=await Collection.create({name:'08 Emoji分组',teamId:team.id,createdById:admin.id,permission:null,icon:'🤖',color:'#2563EB'});
 const emojiDoc=await doc('Emoji授权文章',null,emojiCollection);await grant(emojiDoc);await emojiCollection.update({documentStructure:[{id:emojiDoc.id,title:emojiDoc.title,url:emojiDoc.path,children:[]}]});
 const display=(await api('navigation.collections')).body.data.collections;
 check(display.find(c=>c.id===tech.id).icon==='collection','original default icon metadata');
 check(display.find(c=>c.id===tech.id).color==='#2563EB','original icon color metadata');
 check(display.find(c=>c.id===tech.id).isPrivate===true,'native private collection icon semantics');
 check(display.find(c=>c.id===emojiCollection.id).icon==='🤖','custom emoji metadata');
 // 只为独立合成环境的浏览器验收保存测试会话，不生成真实员工会话。

 await software.update({icon:'collection',color:'#2563EB'});
 const emojiArticle=await Document.findOne({where:{collectionId:tech.id,title:'00 首页与导航'}});assert(emojiArticle);await emojiArticle.update({icon:'🤖'});
 const defaultArticle=await Document.findOne({where:{collectionId:tech.id,title:'99 部门共创区'}});assert(defaultArticle);
 const nativeDefault=await doc('全员嵌套默认',fullDoc.id,full);
 const nativeDeep=await doc('全员深层默认',nativeDefault.id,full);
 const nativeEmoji=await doc('全员Emoji文章',fullDoc.id,full);await nativeEmoji.update({icon:'🤖'});
 const nativeSvg=await doc('全员SVG文章',fullDoc.id,full);await nativeSvg.update({icon:'collection',color:'#2563EB'});
 const nodeFor=(d,children=[])=>({id:d.id,title:d.title,url:d.path,icon:d.icon,color:d.color,children});
 await full.update({documentStructure:[nodeFor(fullDoc,[nodeFor(nativeDefault,[nodeFor(nativeDeep)]),nodeFor(nativeEmoji),nodeFor(nativeSvg)])]});
 const currentTech=await Collection.findByPk(tech.id,{includeDocumentStructure:true});
 const addIcons=nodes=>nodes.map(n=>({...n,...(n.id===software.id?{icon:software.icon,color:software.color}:n.id===emojiArticle.id?{icon:emojiArticle.icon}:{}),children:addIcons(n.children||[])}));
 await tech.update({documentStructure:addIcons(currentTech.documentStructure)});
 const iconTree=(await api('navigation.collections',viewer,{collectionId:tech.id})).body.data.collections[0];
 const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children)]);const iconNodes=flatten(iconTree.documents);
 check(iconNodes.find(n=>n.id===software.id).icon==='collection','article custom SVG metadata');
 check(iconNodes.find(n=>n.id===software.id).color==='#2563EB','article custom color metadata');
 check(iconNodes.find(n=>n.id===emojiArticle.id).icon==='🤖','article custom Emoji metadata');
 check(!iconNodes.find(n=>n.id===defaultArticle.id).icon,'article default icon has no custom value');
 check(iconNodes.every(n=>iconTree.documentIds.includes(n.id)),'icon metadata only accompanies readable nodes');
 const emptyCollection=await Collection.create({name:'03 空集合',teamId:team.id,createdById:admin.id,permission:CollectionPermission.Read});const fs=require('fs');fs.writeFileSync('/tmp/navigation-qa-session.json',JSON.stringify({token:viewer.getSessionToken(),adminToken:admin.getSessionToken(),techId:tech.id,fullDocId:fullDoc.id,nativeDefaultId:nativeDefault.id,nativeDeepId:nativeDeep.id,nativeEmojiId:nativeEmoji.id,nativeSvgId:nativeSvg.id,emojiArticleId:emojiArticle.id,defaultArticleId:defaultArticle.id,fullId:full.id,emptyId:emptyCollection.id,emojiId:emojiCollection.id,softwareId:software.id,softwarePath:software.path}),{mode:0o600});
 console.log(JSON.stringify({passed:true,checks,visibleRoots:tree.map(n=>n.title),syntheticOnly:true}));await sequelize.close();process.exit(0);
})().catch(e=>{console.error(e.stack);process.exit(1)});
