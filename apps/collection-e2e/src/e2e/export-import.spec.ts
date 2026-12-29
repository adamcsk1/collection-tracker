import { readFile, writeFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { buildCollectionItem } from '../fixtures/collection-item';
import { buildMusicItem } from '../fixtures/musicbrainz';
import { buildBooksItem } from '../fixtures/openlibrary';
import { createExportImportPage } from '../page-objects/export-import.po';
import { createMessageDialog } from '../page-objects/message-dialog.po';
import { createSettingsPage } from '../page-objects/settings.po';
import { expect, seedSeriesTracking, test } from '../support/test';

let exportImportPage: ReturnType<typeof createExportImportPage>;

test.beforeEach(async ({ page }) => {
  exportImportPage = createExportImportPage(page);
});

const waitForApiResponse = (page: Page, method: string, urlPart: string) =>
  page.waitForResponse((response) => response.request().method() === method && response.url().includes(urlPart));

const buildItemWithCustomTag = (title: string, customTag: string) => {
  const item = buildCollectionItem(title, 'movie');
  return { ...item, tags: [...item.tags, customTag] };
};

const buildTagManagement = (
  tag: string,
  overrides: Partial<{
    color: string | null;
    useForImageBorder: boolean;
    useForTextColor: boolean;
    useForImageBadge: boolean;
    weight: number;
  }> = {}
) => ({
  tag,
  color: null,
  useForImageBorder: false,
  useForTextColor: false,
  useForImageBadge: false,
  weight: 0,
  ...overrides,
});

test.describe('Export/Import — tag management export and import', () => {
  const existingTag = `#export-existing-${Date.now()}`;
  const importedTag = `#export-imported-${Date.now()}`;
  const item = {
    ...buildItemWithCustomTag('Import Export Tag Management Movie', existingTag),
    tags: [existingTag, importedTag],
  };
  const exportedExistingConfig = buildTagManagement(existingTag, {
    color: '#111111',
    useForImageBorder: true,
    weight: 3,
  });
  const exportedImportedConfig = buildTagManagement(importedTag, {
    color: '#222222',
    useForImageBadge: true,
    weight: 2,
  });
  const localExistingConfig = buildTagManagement(existingTag, {
    color: '#999999',
    useForTextColor: true,
    weight: 9,
  });

  test.beforeEach(async ({ api, autoLogin, page }) => {
    await autoLogin();
    await api.request('POST', '/api/v1/users/me/tags', []);
    await api.request('POST', '/api/v1/collection-items', item);
    await api.request('POST', '/api/v1/users/me/tags', [exportedExistingConfig, exportedImportedConfig]);
    const getTagManagementResponsePromise = waitForApiResponse(page, 'GET', '/api/v1/users/me/tags');
    await exportImportPage.visit();
    await getTagManagementResponsePromise;
  });

  test('exports tag management and imports them while skipping conflicts', async ({ api, page }) => {
    const exportPath = test.info().outputPath('collection-tracker-tag-management.json');
    const downloadPromise = page.waitForEvent('download');
    await exportImportPage.getTagManagementExportButton().click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('collection-tracker-tag-management.json');
    await download.saveAs(exportPath);
    const source = await readFile(exportPath, 'utf8');
    expect(JSON.parse(source)).toEqual({
      type: 'collection-tracker-tag-management',
      version: 1,
      tagManagement: [exportedExistingConfig, exportedImportedConfig],
    });

    await api.request('POST', '/api/v1/users/me/tags', [localExistingConfig]);
    const getLocalTagManagementResponsePromise = waitForApiResponse(page, 'GET', '/api/v1/users/me/tags');
    await exportImportPage.visit();
    await getLocalTagManagementResponsePromise;

    const importTagManagementResponsePromise = waitForApiResponse(page, 'POST', '/api/v1/users/me/tags');
    await exportImportPage.getTagManagementImportFileInput().setInputFiles(exportPath);
    await createMessageDialog(page).cancel();
    await importTagManagementResponsePromise;

    const tagManagementResponse = await api.request('GET', '/api/v1/users/me/tags');
    const tagManagementBody = (await tagManagementResponse.json()) as {
      data: Array<ReturnType<typeof buildTagManagement>>;
    };
    expect(tagManagementBody.data).toContainEqual(localExistingConfig);
    expect(tagManagementBody.data).toContainEqual(exportedImportedConfig);
    expect(tagManagementBody.data).not.toContainEqual(exportedExistingConfig);
  });
});

test('reloads tags and resets omitted preferences before the next edit after a full import', async ({
  api,
  autoLoginWithNewUser,
  page,
}) => {
  await autoLoginWithNewUser();
  const settings = createSettingsPage(page);
  const settingsPath = '/api/v1/users/me/settings';
  await api.request('POST', settingsPath, { theme: 'dark', animatedBackground: false });
  await api.request('POST', '/api/v1/users/me/tags', [buildTagManagement('#old')]);
  await settings.visitBasics();
  await page.reload();
  await expect(settings.getThemeSelect()).toHaveValue('dark');
  await expect(settings.getAnimatedBackgroundCheckbox()).not.toBeChecked();
  await settings.getNavToggle().click();
  await settings.getNavLink('export-import').click();

  const backup = {
    type: 'collection-tracker-export',
    version: 11,
    userSettings: {},
    collectionItems: [],
    tagManagement: [buildTagManagement('#imported')],
    trackingData: {},
  };
  await exportImportPage.getCollectionDataImportFileInput().setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  const restoring = waitForApiResponse(page, 'POST', '/api/v1/users/me/imports');
  await createMessageDialog(page).confirm('Collection data');
  expect((await restoring).status()).toBe(200);
  await expect(exportImportPage.getToastMessage()).toBeVisible();
  const downloading = page.waitForEvent('download');
  await exportImportPage.getTagManagementExportButton().click();
  const path = test.info().outputPath('imported-tags.json');
  await (await downloading).saveAs(path);
  expect(JSON.parse(await readFile(path, 'utf8')).tagManagement).toEqual(backup.tagManagement);

  await settings.getNavToggle().click();
  await settings.getNavLink('basics').click();
  await expect(settings.getThemeSelect()).toHaveValue('light');
  await expect(settings.getAnimatedBackgroundCheckbox()).toBeChecked();
  const saving = waitForApiResponse(page, 'POST', settingsPath);
  await settings.getAnimatedBackgroundCheckbox().uncheck();
  const saved = await saving;
  expect(saved.status()).toBe(200);
  expect(saved.request().postDataJSON()).toMatchObject({ theme: 'light', animatedBackground: false });
});

test.describe('Export/Import — collection data export', () => {
  const seriesImdbId = 'tt8400001';
  const watchedImdbId = 'tt8400002';
  const plannedYear = new Date().getFullYear() + 1;
  const discoveryItems = [
    {
      ...buildBooksItem('Export Work Book'),
      externalItemId: 'OL123W',
      externalIds: [
        { source: 'openlibrary', id: 'OL123W' },
        { source: 'isbn', id: '9780306406157' },
      ],
      plannedYear,
    },
    {
      ...buildMusicItem('Export Release Group Album'),
      externalItemId: 'release-group:a1b2c3d4-e5f6-7890-abcd-ef1234567890',
      externalIds: [
        { source: 'musicbrainz', id: 'release-group:a1b2c3d4-e5f6-7890-abcd-ef1234567890' },
        { source: 'musicbrainz', id: 'f509c5ff-ad54-4dde-b61e-24f750965835' },
      ],
      plannedYear,
    },
  ];

  test.beforeEach(async ({ api, autoLogin }) => {
    await autoLogin();
    await api.request('POST', '/api/v1/users/me/tags', []);
    await api.request('POST', '/api/v1/collection-items', {
      ...buildCollectionItem('Export Movie', 'movie'),
      plannedYear,
    });
    for (const item of discoveryItems) {
      expect((await api.request('POST', '/api/v1/collection-items', item)).status()).toBe(200);
    }
    await api.request('POST', '/api/v1/collection-items', {
      ...buildCollectionItem('Export Series', 'series', seriesImdbId),
      listType: 'tracking',
    });
    await api.request('POST', '/api/v1/collection-items', {
      ...buildCollectionItem('Export Tracker Movie', 'movie', watchedImdbId),
      listType: 'tracking',
    });
    await seedSeriesTracking(api, seriesImdbId, {
      seasons: [{ season: 1, episodes: 2, titles: ['Pilot', 'Second'] }],
    });
    await seedSeriesTracking(api, seriesImdbId, {
      completedEpisodes: [{ season: 1, episode: 1 }],
    });
    await exportImportPage.visit();
  });

  test('exports collection data to a JSON file', async ({ page }) => {
    const exportPath = test.info().outputPath('collection-tracker-export.json');
    const getExportResponsePromise = waitForApiResponse(page, 'GET', '/api/v1/users/me/export');
    const downloadPromise = page.waitForEvent('download');
    await exportImportPage.getCollectionDataExportButton().click();
    expect((await getExportResponsePromise).status()).toBe(200);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('collection-tracker-export.json');
    await download.saveAs(exportPath);

    const source = await readFile(exportPath, 'utf8');
    const parsed = JSON.parse(source);
    expect(parsed.type).toBe('collection-tracker-export');
    expect(parsed.version).toBe(11);
    expect(Array.isArray(parsed.collectionItems)).toBe(true);
    expect(parsed.collectionItems.length).toBeGreaterThan(0);
    expect(Array.isArray(parsed.tagManagement)).toBe(true);
    expect(parsed.collectionItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Export Movie', plannedYear }),
        ...discoveryItems.map((item) =>
          expect.objectContaining({
            title: item.title,
            externalProvider: item.externalProvider,
            externalItemId: item.externalItemId,
            canonicalItemId: `${item.externalProvider}:${item.externalItemId}`,
            externalIds: expect.arrayContaining(item.externalIds),
            listType: item.listType,
            plannedYear,
          })
        ),
      ])
    );
    expect(parsed.trackingData[`omdb/${seriesImdbId}`]).toEqual({
      seasons: [{ season: 1, episodes: 2, titles: ['Pilot', 'Second'] }],
      completedEpisodes: [{ season: 1, episode: 1 }],
    });
    const trackerItem = parsed.collectionItems.find(
      (collectionItem: { IMDbId: string; listType: string }) =>
        collectionItem.IMDbId === watchedImdbId && collectionItem.listType === 'tracking'
    );
    expect(trackerItem).not.toBeUndefined();
    expect(trackerItem.title).toBe('Export Tracker Movie');
    expect(trackerItem.contentType).toBe('movie');
    expect(trackerItem.favorite).toBe(false);
  });

  test('imports collection data from an exported JSON file', async ({ api, page }) => {
    const exportPath = test.info().outputPath('collection-tracker-export.json');
    const getExportResponsePromise = waitForApiResponse(page, 'GET', '/api/v1/users/me/export');
    const downloadPromise = page.waitForEvent('download');
    await exportImportPage.getCollectionDataExportButton().click();
    expect((await getExportResponsePromise).status()).toBe(200);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('collection-tracker-export.json');
    await download.saveAs(exportPath);
    await readFile(exportPath, 'utf8');

    const createExtraItemResponse = await api.request(
      'POST',
      '/api/v1/collection-items',
      buildCollectionItem('Imported State Should Remove This', 'movie', 'tt8500001')
    );
    expect(createExtraItemResponse.status()).toBe(200);
    await api.request('POST', '/api/v1/users/me/tags', []);
    const importCollectionDataResponsePromise = waitForApiResponse(page, 'POST', '/api/v1/users/me/imports');

    await exportImportPage.getCollectionDataImportFileInput().setInputFiles(exportPath);
    await createMessageDialog(page).confirm('Collection data');
    expect((await importCollectionDataResponsePromise).status()).toBe(200);

    const libraryResponse = await api.request('GET', '/api/v1/collection-items?limit=100&listType=library');
    const libraryBody = (await libraryResponse.json()) as {
      data: Array<{ title: string }>;
      page: { limit: number; hasMore: boolean; nextCursor: string | null };
    };
    expect(libraryBody.page).toEqual({ limit: 100, hasMore: false, nextCursor: null });
    const libraryTitles = libraryBody.data.map((collectionItem) => collectionItem.title);
    expect(libraryTitles).toContain('Export Movie');
    expect(libraryTitles).not.toContain('Imported State Should Remove This');
    expect(libraryBody.data).toContainEqual(expect.objectContaining({ title: 'Export Movie', plannedYear }));
    for (const item of discoveryItems) {
      const response = await api.request('GET', `/api/v1/collection-items?limit=100&listType=${item.listType}`);
      const body = (await response.json()) as { data: unknown[] };
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject({
        title: item.title,
        externalProvider: item.externalProvider,
        externalItemId: item.externalItemId,
        canonicalItemId: `${item.externalProvider}:${item.externalItemId}`,
        externalIds: expect.arrayContaining(item.externalIds),
        listType: item.listType,
        plannedYear,
      });
    }

    const completedEpisodesResponse = await api.request(
      'GET',
      `/api/v1/collection-items/omdb/${seriesImdbId}/tracking/completed-episodes`
    );
    const completedEpisodesBody = (await completedEpisodesResponse.json()) as {
      data: { completedEpisodes: Array<{ season: number; episode: number }> };
    };
    expect(completedEpisodesBody.data.completedEpisodes).toEqual([{ season: 1, episode: 1 }]);

    const trackingResponse = await api.request('GET', '/api/v1/collection-items?limit=100&listType=tracking');
    const trackingBody = (await trackingResponse.json()) as {
      data: Array<{ title: string }>;
      page: { limit: number; hasMore: boolean; nextCursor: string | null };
    };
    expect(trackingBody.page).toEqual({ limit: 100, hasMore: false, nextCursor: null });
    const trackingTitles = trackingBody.data.map((collectionItem) => collectionItem.title);
    expect(trackingTitles).toContain('Export Tracker Movie');
  });

  test('restores a normalized backup that grew beyond 1 MiB across list copies', async ({ api, page }) => {
    const title = 'x'.repeat(1023) + 'İ';
    const collectionItems = ['library', 'up-next', 'tracking', 'wishlist'].map((listType) => ({
      ...buildCollectionItem(title),
      listType,
      watchedAt: null,
      externalIds: Array.from({ length: 180 }, (_alias, index) => ({
        source: 'omdb',
        id: `${listType}-${index}`.padEnd(512, 'x'),
      })),
    }));
    const backup = {
      type: 'collection-tracker-export',
      version: 11,
      userSettings: {},
      collectionItems,
      tagManagement: [],
      trackingData: {},
    };
    expect(Buffer.byteLength(JSON.stringify(backup))).toBeLessThan(1024 * 1024);
    expect((await api.request('POST', '/api/v1/users/me/imports', backup)).status()).toBe(200);
    const downloading = page.waitForEvent('download');
    await exportImportPage.getCollectionDataExportButton().click();
    const exportPath = test.info().outputPath('expanded-backup.json');
    await (await downloading).saveAs(exportPath);
    const restoring = waitForApiResponse(page, 'POST', '/api/v1/users/me/imports');
    await exportImportPage.getCollectionDataImportFileInput().setInputFiles(exportPath);
    await createMessageDialog(page).confirm('Collection data');
    const restored = await restoring;
    expect(restored.request().postDataBuffer()!.length).toBeGreaterThan(1024 * 1024);
    expect(restored.status()).toBe(200);
    const { data } = await (await api.request('GET', '/api/v1/users/me/export')).json();
    expect(data.collectionItems).toHaveLength(4);
    for (const copy of data.collectionItems) {
      expect(copy.titleLower).toBe(title.toLowerCase());
      expect(copy.externalIds).toHaveLength(722);
    }
  });

  test('rejects obsolete collection data without changing the collection', async ({ api, page }) => {
    let libraryItemsBeforeImport: unknown[] = [];
    const exportPath = test.info().outputPath('collection-tracker-export.json');
    const getExportResponsePromise = waitForApiResponse(page, 'GET', '/api/v1/users/me/export');
    const downloadPromise = page.waitForEvent('download');
    await exportImportPage.getCollectionDataExportButton().click();
    expect((await getExportResponsePromise).status()).toBe(200);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('collection-tracker-export.json');
    await download.saveAs(exportPath);
    const source = await readFile(exportPath, 'utf8');
    const exportData = JSON.parse(source);
    await writeFile(exportPath, JSON.stringify({ ...exportData, version: 10 }), 'utf8');

    const createPreservedItemResponse = await api.request(
      'POST',
      '/api/v1/collection-items',
      buildCollectionItem('Rejected Import Must Preserve This', 'movie', 'tt8500002')
    );
    expect(createPreservedItemResponse.status()).toBe(200);
    const libraryBeforeImportResponse = await api.request('GET', '/api/v1/collection-items?limit=100&listType=library');
    const libraryBeforeImportBody = (await libraryBeforeImportResponse.json()) as { data: unknown[] };
    libraryItemsBeforeImport = libraryBeforeImportBody.data;
    const importCollectionDataResponsePromise = waitForApiResponse(page, 'POST', '/api/v1/users/me/imports');

    await exportImportPage.getCollectionDataImportFileInput().setInputFiles(exportPath);
    await createMessageDialog(page).confirm('Collection data');
    expect((await importCollectionDataResponsePromise).status()).toBe(400);

    await expect(exportImportPage.getToastMessage()).toContainText([
      'Could not import the collection data. Please select a valid collection tracker export file.',
    ]);
    const libraryAfterImportResponse = await api.request('GET', '/api/v1/collection-items?limit=100&listType=library');
    const libraryAfterImportBody = (await libraryAfterImportResponse.json()) as { data: unknown[] };
    expect(libraryAfterImportBody.data).toEqual(libraryItemsBeforeImport);
  });

  test('sends selected IMDb ID file content for collection-item import', async ({ api, page }) => {
    const imdbSource = '- https://www.imdb.com/title/tt8600001/\n- tt8600002';
    const importPath = test.info().outputPath('imdb-import.md');
    await writeFile(importPath, imdbSource, 'utf8');
    for (const imdbId of ['tt8600001', 'tt8600002']) {
      const response = await api.request(
        'POST',
        '/api/v1/collection-items',
        buildCollectionItem(`IMDb Import ${imdbId}`, 'movie', imdbId)
      );
      expect(response.status()).toBe(200);
    }

    const importCollectionItemsResponsePromise = waitForApiResponse(page, 'POST', '/api/v1/collection-items/imports');
    await exportImportPage.getCollectionItemsImdbIdImportFileInput().setInputFiles(importPath);
    const importCollectionItemsResponse = await importCollectionItemsResponsePromise;
    expect(importCollectionItemsResponse.request().postDataJSON()).toEqual({ source: imdbSource });
    expect(importCollectionItemsResponse.status()).toBe(200);
    expect(await importCollectionItemsResponse.json()).toEqual({
      data: { totalCount: 2, importedCount: 0, skippedCount: 2, errorCount: 0 },
    });
  });
});
