// Site categories and the Sites-tab search: pure functions, no browser.
import assert from 'node:assert/strict';
import {
  UNCATEGORIZED,
  categoryList,
  categoryOf,
  cleanCategoryName,
  matchesSearch,
  totalsByCategory
} from '../src/lib/categories.ts';

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try {
    fn();
    pass++;
    console.log('  ok  ', name);
  } catch (e) {
    console.error('  FAIL', name, '\n       ', (e as Error).message);
    process.exitCode = 1;
  }
};

t('well-known sites get a built-in category, others none', () => {
  assert.equal(categoryOf('youtube.com'), 'Entertainment');
  assert.equal(categoryOf('github.com'), 'Work');
  assert.equal(categoryOf('some-unknown-site.dev'), UNCATEGORIZED);
});

t('subdomains inherit, and the more specific entry wins', () => {
  assert.equal(categoryOf('music.youtube.com'), 'Entertainment');
  assert.equal(categoryOf('docs.google.com'), 'Work');
  assert.equal(categoryOf('google.com'), UNCATEGORIZED);
});

t('the user\'s choice beats the built-in guess, including "Uncategorized"', () => {
  assert.equal(categoryOf('youtube.com', { 'youtube.com': 'Learning' }), 'Learning');
  assert.equal(categoryOf('m.youtube.com', { 'youtube.com': 'Learning' }), 'Learning');
  assert.equal(categoryOf('youtube.com', { 'youtube.com': UNCATEGORIZED }), UNCATEGORIZED);
});

t('the pick list holds defaults, custom names and names in use, once each', () => {
  const list = categoryList({
    customCategories: ['Finance', 'Work'],
    categories: { 'a.com': 'Health' }
  });
  assert.ok(list.includes('Finance') && list.includes('Health'));
  assert.equal(list.filter((n) => n === 'Work').length, 1);
  assert.ok(!list.includes(UNCATEGORIZED));
});

t('category names are tidied and reserved names refused', () => {
  assert.equal(cleanCategoryName('  Side   project '), 'Side project');
  assert.equal(cleanCategoryName('uncategorized'), '');
  assert.equal(cleanCategoryName('   '), '');
});

t('search matches domain, category or page path; every word must hit', () => {
  const row = { domain: 'github.com', category: 'Work', paths: ['/anthropics/claude-code'] };
  assert.ok(matchesSearch('', row));
  assert.ok(matchesSearch('GitHub', row));
  assert.ok(matchesSearch('work', row));
  assert.ok(matchesSearch('claude', row));
  assert.ok(matchesSearch('git work', row));
  assert.ok(!matchesSearch('git social', row));
});

t('category totals are summed and sorted', () => {
  const totals = totalsByCategory([
    { category: 'Work', seconds: 100 },
    { category: 'Social', seconds: 400 },
    { category: 'Work', seconds: 50 }
  ]);
  assert.deepEqual(totals, [
    { name: 'Social', seconds: 400 },
    { name: 'Work', seconds: 150 }
  ]);
});

console.log(`\n${pass} checks passed`);
