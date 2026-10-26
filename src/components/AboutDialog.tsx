import { useEffect, useState } from 'react';
import { ArrowUpRight, GitFork } from 'lucide-react';
import { GITHUB_URL } from '../config/app';
import { applicationVersion, openGitHub } from '../platform/about';
import { Modal } from './Modal';
import logo from '../assets/galnavi-logo.svg';

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [version, setVersion] = useState('读取中…'); const [error, setError] = useState<string>();
  useEffect(() => { let active = true; void applicationVersion().then((value) => { if (active) setVersion(value); }).catch(() => { if (active) setVersion('无法读取应用版本'); }); return () => { active = false; }; }, []);
  return <Modal title="关于 GalNavi" onClose={onClose} className="about-dialog">
    <div className="about-hero"><div className="about-logo"><img src={logo} alt=""/></div><h3>GalNavi</h3><span className="about-version">版本 {version}</span></div>
    <p className="about-description">将文字攻略化为清晰的路线图，<br/>在本机编辑攻略，记录每一次路线选择。</p>
    <div className="about-footer"><button className="about-github" data-initial-focus title={GITHUB_URL} aria-label="GitHub 项目" onClick={() => void openGitHub().catch((reason: unknown) => setError(`打开 GitHub 失败：${reason instanceof Error ? reason.message : '系统浏览器不可用'}`))}><GitFork size={17}/><span>GitHub 项目</span><ArrowUpRight size={16}/></button>
      <p className="about-update-note">请前往 GitHub 下载新版，退出应用后运行安装包。</p></div>
    {error && <div className="about-error"><p role="alert">{error}。可复制地址后访问。</p><input aria-label="GitHub 项目地址" readOnly value={GITHUB_URL} onFocus={(event) => event.currentTarget.select()}/></div>}
  </Modal>;
}
