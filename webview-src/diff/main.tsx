import '../common/base.css';
import './style.css';
import { render } from 'preact';
import { call, on } from '../common/rpc';
import { DiffViewer } from './viewer';

render(<DiffViewer rpc={{ call, on }} />, document.getElementById('app')!);
