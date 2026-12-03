import { strict as assert } from 'node:assert';
import * as http from 'node:http';
import { after, before, test } from 'node:test';
import { findMaliciousPackages, JsonFetcher } from '../../shared/dependencies';

let server: http.Server;
let base: string;
const bodies: any[] = [];
let status = 200;

before(async () => {
	server = http.createServer((req, res) => {
		let raw = '';
		req.on('data', (d) => (raw += d));
		req.on('end', () => {
			if (req.method !== 'POST' || req.url !== '/v1/querybatch') {
				res.writeHead(404).end();
				return;
			}
			const body = JSON.parse(raw);
			bodies.push(body);
			const results = body.queries.map((q: { package: { name: string } }) =>
				q.package.name === 'evil-pkg' ? { vulns: [{ id: 'GHSA-xxxx' }, { id: 'MAL-2025-1234' }] } : q.package.name === 'old-pkg' ? { vulns: [{ id: 'GHSA-only' }] } : {},
			);
			res.writeHead(status, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ results }));
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => server.close());

const fetcher: JsonFetcher = (url, init) => fetch(url, init);

test('findMaliciousPackages: one batch query, only MAL advisories count', async () => {
	const found = await findMaliciousPackages(
		[
			{ ecosystem: 'npm', name: 'left-pad', version: '1.3.0' },
			{ ecosystem: 'npm', name: 'evil-pkg' },
			{ ecosystem: 'PyPI', name: 'old-pkg', version: '0.1' },
		],
		fetcher,
		base,
	);
	assert.deepEqual(found, [{ dependency: { ecosystem: 'npm', name: 'evil-pkg' }, advisories: ['MAL-2025-1234'] }]);
	assert.deepEqual(bodies.at(-1), {
		queries: [
			{ package: { name: 'left-pad', ecosystem: 'npm' }, version: '1.3.0' },
			{ package: { name: 'evil-pkg', ecosystem: 'npm' } },
			{ package: { name: 'old-pkg', ecosystem: 'PyPI' }, version: '0.1' },
		],
	});
});

test('findMaliciousPackages: fails when the service does not answer properly, so the check can be skipped', async () => {
	status = 503;
	try {
		await assert.rejects(findMaliciousPackages([{ ecosystem: 'npm', name: 'x' }], fetcher, base), /503/);
	} finally {
		status = 200;
	}
	await assert.rejects(findMaliciousPackages([{ ecosystem: 'npm', name: 'x' }], fetcher, 'http://127.0.0.1:1'));
});
