"""仅为本仓库隔离安装验收生成 v0.9 合成历史并核验迁移；不制造任务成功证据。"""
import argparse
import hashlib
import json
import sqlite3
import sys
from pathlib import Path
from contextlib import closing

ROOT=Path(__file__).resolve().parents[2]


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation',choices=['seed','verify'])
    parser.add_argument('--source',type=Path,required=True)
    parser.add_argument('--data',type=Path,required=True)
    parser.add_argument('--previous-schema',type=int,default=6)
    args=parser.parse_args()
    source=args.source.resolve();data=args.data.resolve()
    if not source.is_relative_to(ROOT) or not data.is_relative_to(ROOT/'build'):
        parser.error('只允许本仓库源码与 build 隔离数据；禁止真实用户历史目录')
    sys.path.insert(0,str(source))
    from agent.persistence.store import SQLiteStore,SCHEMA_VERSION
    from agent.server.projects import ProjectRegistry
    snapshot=data/'upgrade-contract.json'
    if args.operation=='seed':
        if SCHEMA_VERSION!=args.previous_schema:parser.error('旧版 schema 不匹配')
        store=SQLiteStore(data)
        try:
            folder=data/'保留用户工程';folder.mkdir()
            (folder/'original.txt').write_text('升级不得覆盖的合成用户文件',encoding='utf-8')
            project,thread,_=ProjectRegistry(store).open(str(folder),active_model=None)
            project.state.append_message(thread.id,role='user',content='合成旧会话：升级保留，不代表任何任务已执行')
            plan=store.task_plans.create(thread.id,'待恢复的合成任务',[{'description':'未执行步骤','verification':'必须真实运行后才可完成'}])
            checkpoint=store.task_plans.checkpoint(plan,'安装升级前：步骤尚未执行')
            project.knowledge().save('升级约定','保留原工程、历史、凭据和待执行步骤',trust='user')
            store.set_setting('v10.upgrade.canary','retained')
            store.set_setting('permission_mode','workspace')
            store.set_setting('v11.upgrade.model-fixture','gemma4:31b')
            attachment_id=None
            scheduled_id=None
            if SCHEMA_VERSION>=10:
                from PIL import Image
                from agent.persistence.scheduler import TaskSchedulerStore
                attachment_id='a'*32
                image_dir=data/'message-images';image_dir.mkdir()
                image_path=image_dir/attachment_id
                Image.new('RGB',(16,16),'blue').save(image_path,format='PNG')
                project.state.append_message(thread.id,role='user',content='合成图片历史',
                    attachments=[dict(id=attachment_id,name='upgrade.png',mime='image/png',width=16,height=16,
                                      size=image_path.stat().st_size,sha256=digest(image_path))],vision_binding='b'*64)
                scheduler=TaskSchedulerStore(store,lambda:1_800_000_000_000,lambda:{})
                scheduled_id=scheduler.save(dict(kind='reminder',title='保留提醒',body='升级校验',zone='UTC',enabled=False,
                    rule=dict(type='daily',time='09:00'),missed='skip',retries=0,timeout=10))['id']
                from agent.core.model_catalog import KEY, validate_catalog
                store.set_setting(KEY,json.dumps(validate_catalog({
                    'connections':[dict(connection_id='upgrade-ollama',display_name='既有模型配置',provider_type='ollama',
                      base_url='http://127.0.0.1:11434',enabled=True,credential_reference=None)],
                    'profiles':[dict(model_profile_id='upgrade-model',display_name='gemma4:31b',
                      connection_id='upgrade-ollama',model_id='gemma4:31b')]})))
            snapshot.write_text(json.dumps({'project':project.id,'thread':thread.id,'plan':plan,'checkpoint':checkpoint,
                'original':str(folder/'original.txt'),'digest':digest(folder/'original.txt'),
                'attachment':attachment_id,'scheduled':scheduled_id,
                'encrypted_files':{p.name:digest(p) for p in (data/'desktop').glob('*-secrets.json')}}),encoding='utf-8')
        finally:store.close()
        print(json.dumps({'seeded':True,'schema':SCHEMA_VERSION,'task_state':'pending'},ensure_ascii=False))
        return
    # Verify that the installed application already migrated it, before opening a source store.
    with closing(sqlite3.connect((data/'local-coding-agent.sqlite3').as_uri()+'?mode=ro',uri=True)) as db:
        assert db.execute('PRAGMA user_version').fetchone()[0]==SCHEMA_VERSION,'安装版尚未迁移，禁止由验收脚本代替迁移'
    contract=json.loads(snapshot.read_text(encoding='utf-8'));store=SQLiteStore(data)
    try:
        assert store.get_setting('v10.upgrade.canary')=='retained'
        assert store.get_setting('permission_mode')=='workspace'
        assert all(step['state']=='pending' for step in store.task_plans.get(contract['plan'])['steps'])
        assert store.task_plans.latest_checkpoint(contract['plan'])['id']==contract['checkpoint']
        assert store.connection.execute('SELECT COUNT(*) FROM messages WHERE thread_id=?',(contract['thread'],)).fetchone()[0]>=1
        assert store.connection.execute('SELECT COUNT(*) FROM project_memories WHERE project_id=?',(contract['project'],)).fetchone()[0]==1
        assert digest(Path(contract['original']))==contract['digest']
        assert all(digest(data/'desktop'/name)==value for name,value in contract['encrypted_files'].items())
        assert store.get_setting('v11.upgrade.model-fixture')=='gemma4:31b'
        if contract.get('attachment'):
            from agent.core.model_catalog import KEY
            record=store.connection.execute('SELECT attachments FROM message_images').fetchone()
            saved=json.loads(record[0])[0]
            assert saved['id']==contract['attachment'] and digest(data/'message-images'/saved['id'])==saved['sha256']
            task=store.connection.execute('SELECT title,kind FROM scheduled_tasks WHERE id=?',(contract['scheduled'],)).fetchone()
            assert tuple(task)==('保留提醒','reminder')
            assert json.loads(store.get_setting(KEY))['profiles'][0]['model_id']=='gemma4:31b'
        if args.previous_schema != SCHEMA_VERSION:
            assert any((data/'backups').iterdir())
    finally:store.close()
    print(json.dumps({'result':'PASS','schema':SCHEMA_VERSION,'history':True,'pending_task':True,'checkpoint':True,'memory':True,
        'original_file':True,'encrypted_files':True,'scheduler_and_images':bool(contract.get('attachment')),
        'migration_backup_required':args.previous_schema != SCHEMA_VERSION},ensure_ascii=False))


if __name__=='__main__':main()
