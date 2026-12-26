import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const agent = source('server/app-qa-agent.ts');
const tree = ts.createSourceFile('agent.ts', agent, ts.ScriptTarget.Latest, true);
const initializer = name => tree.statements.filter(ts.isVariableStatement)
  .flatMap(s => [...s.declarationList.declarations])
  .find(d => d.name.getText(tree) === name).initializer.getText(tree);
const routes = vm.runInNewContext(initializer('LOCAL_ROUTE_MAP'), {}, { timeout: 500 });

test('Social Hub has one declared route, a real expected control and one content mission', () => {
  assert.match(source('client/src/App.tsx'), /<Route\s+path=["']\/social-hub["']/);
  assert.match(source('client/src/pages/social-hub.tsx'), /data-testid="button-when-best">Mejor hora<\/Button>/);
  const social = routes.filter(r => r.path === '/social-hub');
  assert.equal(social.length, 1);
  assert.deepEqual([...social[0].expectedClicks], ['Mejor hora']);
  const missions = source('shared/app-qa-missions.ts');
  assert.equal(missions.match(/['"]\/social-hub['"]/g)?.length, 1);
  assert.match(missions, /id: 'content'.*'\/social-hub'/);
});

test('the default visual scout keeps Social Hub in scope with the other routes', () => {
  const fn = tree.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === 'runVisualClickScout');
  const expression = fn.parameters[0].initializer.getText(tree);
  const auto = vm.runInNewContext(expression, { LOCAL_ROUTE_MAP: routes }, { timeout: 500 });
  assert.deepEqual(Array.from(auto, r => r.path), Array.from(routes, r => r.path));
});
