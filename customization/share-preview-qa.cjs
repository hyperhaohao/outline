require('/opt/outline/build/server/scripts/bootstrap');
const {sequelize}=require('/opt/outline/build/server/storage/database');
const {Team,User,AuthenticationProvider,Collection,Document,Share}=require('/opt/outline/build/server/models');
const {parser}=require('/opt/outline/build/server/editor');
const {CollectionPermission}=require('/opt/outline/build/shared/types');
const assert=require('node:assert/strict');
let checks=0;
function check(value,label){assert.ok(value,label);checks++;}
(async()=>{
 check(process.env.DATABASE_URL.includes('@rmwiki-branding-db:'),'isolated database guard');
 await sequelize.query('TRUNCATE teams CASCADE');
 const team=await Team.create({name:'合成工作区',subdomain:'preview-qa',sharing:true});
 const provider=await AuthenticationProvider.create({name:'oidc',providerId:'qa',enabled:true,teamId:team.id});
 async function user(role,name){return User.create({name,email:name+'@qa.example',teamId:team.id,role,lastActiveAt:new Date(),authentications:[{authenticationProviderId:provider.id,providerId:name}]},{include:'authentications'});}
 const owner=await user('admin','owner'); await user('admin','backup'); const reader=await user('member','reader'); const guest=await user('guest','guest');
 const collection=await Collection.create({name:'合成集合',teamId:team.id,createdById:owner.id,permission:CollectionPermission.Read,sharing:true});
 const secret='QA_SECRET_BODY_NEVER_ANONYMOUS_13682';
 async function doc(title){return Document.create({title,text:secret,content:parser.parse(secret).toJSON(),teamId:team.id,collectionId:collection.id,createdById:owner.id,lastModifiedById:owner.id,publishedAt:new Date(),editorVersion:'12.0.0'});}
 const document=await doc('合成文章标题'); await collection.addDocumentToStructure(document);
 const share=await Share.create({teamId:team.id,userId:owner.id,documentId:document.id,urlId:'qa-preview',published:false,audience:'workspace',internalEnabled:true,includeChildDocuments:false});
 const path='/s/qa-preview'; const base='http://127.0.0.1:3000';
 async function request(p=path,actor,accept){const res=await fetch(base+p,{headers:{...(actor?{Authorization:'Bearer '+actor.getSessionToken()}:{}),...(accept?{Accept:accept}:{})},redirect:'follow'});return {res,html:await res.text()};}
 async function fallback(label,p=path,actor){const {res,html}=await request(p,actor);check(html.includes('<title>瑞玛知识库</title>'),label+' fallback');check(!html.includes('合成文章标题')&&!html.includes(secret),label+' no old data');check(html.includes('og:image')&&html.includes('/images/ruima-logo-v2.png'),label+' logo');}
 let {res,html}=await request();check(res.status===200,'valid preview status');check(html.includes('<title>合成文章标题</title>'),'article title');check(html.includes('property="og:title" content="合成文章标题"'),'og title');check(html.includes('瑞玛知识库 公司统一的权威的知识门户'),'description');check(!html.includes(secret),'anonymous no body');check(res.headers.get('cache-control').includes('no-store'),'no stale shared cache');
 const logo=await fetch(base+'/images/ruima-logo.png');check(logo.ok&&logo.headers.get('content-type').includes('image/png'),'anonymous logo');check((await logo.arrayBuffer()).byteLength===4555,'correct company logo');
 const api=await fetch(base+'/api/documents.info',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:document.id,shareId:share.id})});check(api.status===401,'anonymous API denied');
 const md=await request(path+'.md');check(md.res.status===404&&!md.html.includes(secret),'markdown denied');
 const accept=await request(path,undefined,'text/markdown');check(accept.res.status===404&&!accept.html.includes(secret),'markdown accept denied');
 const signed=await request(path,reader);check(signed.res.status===200&&signed.html.includes(secret),'member reading preserved');
 const denied=await request(path,guest);check(denied.res.status!==200&&!denied.html.includes(secret),'guest denied');
 await share.update({internalEnabled:false}); await fallback('disabled');await share.update({internalEnabled:true});
 await share.update({revokedAt:new Date()}); await fallback('revoked');await share.update({revokedAt:null});
 await document.update({archivedAt:new Date()});await fallback('archived');await document.update({archivedAt:null});
 await document.destroy();await fallback('deleted');await document.restore();
 await document.update({publishedAt:null});await fallback('unpublished');await document.update({publishedAt:new Date()});
 await owner.update({suspendedAt:new Date()});await fallback('creator suspended');await owner.update({suspendedAt:null});
 await owner.update({role:'guest'});await fallback('creator lost authority');await owner.update({role:'admin'});
 await collection.update({sharing:false});await fallback('collection disabled');await collection.update({sharing:true});
 await team.update({sharing:false});await fallback('workspace disabled');await team.update({sharing:true});
 await fallback('missing','/s/not-existing-preview');await fallback('signed missing','/s/not-existing-preview',reader);
 const outside=await doc('UNSHARED_NAME');const sub=await request(path+'/doc/'+outside.id);check(!sub.html.includes('UNSHARED_NAME')&&!sub.html.includes(secret),'unshared child title denied');
 await document.update({title:'标题 <script>alert(1)</script> & "引号"'});const escaped=await request();check(!escaped.html.includes('<script>alert(1)</script>')&&escaped.html.includes('&lt;script&gt;'),'title HTML escaped');
 await document.update({title:'合成文章标题已更新'});const updated=await request();check(updated.html.includes('<title>合成文章标题已更新</title>'),'renamed article uses current title');
 const home=await request('/');check(home.html.includes('<title>瑞玛知识库</title>')&&home.html.includes('瑞玛知识库 公司统一的权威的知识门户'),'home fallback brand');
 console.log(JSON.stringify({passed:true,checks})); await sequelize.close();process.exit(0);
})().catch(e=>{console.error(e.message);process.exit(1)});
