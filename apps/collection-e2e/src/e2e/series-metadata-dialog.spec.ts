import type { Page, Response } from '@playwright/test';
import { buildCollectionItem } from '../fixtures/collection-item';
import { createCollectionPage } from '../page-objects/collection.po';
import { createMessageDialog } from '../page-objects/message-dialog.po';
import { expect, seedSeriesTracking, test } from '../support/test';

let collectionPage: ReturnType<typeof createCollectionPage>;

test.beforeEach(({ page }) => {
  collectionPage = createCollectionPage(page);
});

const getTrackingItemsResponse = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      response.url().includes('/api/v1/collection-items?') &&
      response.url().includes('listType=tracking')
  );

const waitForTrackingItem = async (responsePromise: Promise<Response>, imdbId: string) => {
  const response = await responsePromise;
  const body = (await response.json()) as { data: Array<{ IMDbId: string }> };
  expect(body.data.some((item) => item.IMDbId === imdbId)).toBe(true);
};

test.describe('Series metadata dialog', () => {
  const imdbId = 'tt8300001';
  const seriesTitle = 'Metadata Dialog Test Show';

  test.beforeEach(async ({ page, autoLogin, api }) => {
    await autoLogin();
    await api.request('POST', '/api/v1/collection-items', {
      ...buildCollectionItem(seriesTitle, 'series', imdbId),
      listType: 'tracking',
    });
    const responsePromise = getTrackingItemsResponse(page);
    await collectionPage.visitTracking();
    await waitForTrackingItem(responsePromise, imdbId);
  });

  for (const supportsSeasonMetadata of [true, false]) {
    test(`saves manual season metadata with provider support ${supportsSeasonMetadata}`, async ({ page }) => {
      await page.route('**/api/v1/external-metadata/providers', (route) =>
        route.fulfill({
          json: {
            data: { providers: [{ name: 'omdb', supportsSeasonMetadata, supportsDirectImdbId: true }] },
          },
        })
      );
      await collectionPage.getListItems().filter({ hasText: seriesTitle }).click();
      await collectionPage.expectItemDialogActionsVisible();
      await collectionPage.openItemActions();
      await collectionPage.getItemDialogManageSeriesMetadataButton().click();
      if (supportsSeasonMetadata) {
        await collectionPage.openSeriesMetadataActions();
        await expect(collectionPage.getSeriesMetadataRefreshButton()).toBeVisible();
        await collectionPage.closeSeriesMetadataActions();
      } else {
        await expect(page.getByTestId('series-metadata-more')).toHaveCount(0);
      }

      await expect(collectionPage.getSeriesMetadataMessage()).toContainText(
        'Expand a season to edit optional episode titles.'
      );
      await collectionPage.getSeriesMetadataAddButton().click();
      await collectionPage.getSeriesMetadataAddButton().click();
      await expect(collectionPage.getSeriesMetadataSeasonToggles().nth(1)).toHaveAttribute('aria-expanded', 'true');

      await collectionPage.expandSeriesMetadataSeason(0);
      await collectionPage.getSeriesMetadataEpisodeInputs().first().fill('0');
      await expect(collectionPage.getSeriesMetadataValidation()).toBeVisible();
      await expect(collectionPage.getSeriesMetadataSaveButton()).toBeDisabled();

      await collectionPage.getSeriesMetadataEpisodeInputs().first().fill('3');
      await expect(collectionPage.getSeriesMetadataSeasonToggles().nth(0)).toContainText('3 episodes');
      await collectionPage.expandSeriesMetadataSeason(1);
      await collectionPage.getSeriesMetadataEpisodeInputs().first().fill('2');
      await expect(collectionPage.getSeriesMetadataValidation()).toHaveCount(0);
      const responsePromise = page.waitForResponse(
        (response) => response.request().method() === 'PUT' && response.url().includes('/tracking/seasons')
      );
      await collectionPage.getSeriesMetadataSaveButton().click();

      expect((await responsePromise).status()).toBe(200);
      await collectionPage.expectItemDialogActionsVisible();
      await collectionPage.openItemActions();
      await expect(collectionPage.getItemDialogManageSeriesMetadataButton()).toBeVisible();
    });
  }

  test('rejects a stale title edit without pruning newer seasons or watched episodes', async ({ page, api }) => {
    const first = { season: 1, episodes: 1 };
    const baseline = await seedSeriesTracking(api, imdbId, { seasons: [first] });
    await collectionPage.getListItemByTitle(seriesTitle).click();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();
    await collectionPage.expandSeriesMetadataSeason(0);
    await collectionPage.getSeriesMetadataEpisodeTitleToggles().first().click();
    await collectionPage.getSeriesMetadataEpisodeTitleInputs().first().fill('Unsaved title');

    const seasons = [first, { season: 2, episodes: 1 }];
    const completedEpisodes = [{ season: 2, episode: 1 }];
    await seedSeriesTracking(api, imdbId, { seasons });
    await seedSeriesTracking(api, imdbId, { completedEpisodes });
    const path = `/api/v1/collection-items/omdb/${imdbId}/tracking`;
    const saving = page.waitForResponse(
      (response) => response.request().method() === 'PUT' && response.url().includes(`${path}/seasons`)
    );
    await collectionPage.getSeriesMetadataSaveButton().click();
    const conflict = await saving;
    expect(conflict.request().postDataJSON().hash).toBe((await baseline.json()).data.item.hash);
    expect(conflict.status()).toBe(409);
    await createMessageDialog(page).confirm();
    await expect(collectionPage.getSeriesMetadataEpisodeTitleInputs().first()).toHaveValue('Unsaved title');
    await expect(collectionPage.getSeriesMetadataDialog().getByTestId('series-metadata-update-error')).toContainText(
      'changed elsewhere'
    );
    expect((await (await api.request('GET', `${path}/seasons`)).json()).data.seasons).toMatchObject(seasons);
    expect((await (await api.request('GET', `${path}/completed-episodes`)).json()).data.completedEpisodes).toEqual(
      completedEpisodes
    );
  });

  test('removes stored season metadata', async ({ page, api }) => {
    await seedSeriesTracking(api, imdbId, {
      seasons: [
        { season: 1, episodes: 3 },
        { season: 2, episodes: 2 },
      ],
    });

    await collectionPage.getListItems().filter({ hasText: seriesTitle }).click();
    await collectionPage.expectItemDialogActionsVisible();
    await collectionPage.getItemDialogManageCompletedEpisodesButton().click();

    await expect(collectionPage.getCompletedEpisodesDialog()).toBeVisible();
    await expect(collectionPage.getCompletedEpisodesNoMetadataMessage()).toHaveCount(0);
    await collectionPage.closeActiveDialogByOverlay();

    await expect(page.getByTestId('completed-episodes-dialog')).toHaveCount(0);
    await expect(collectionPage.getItemDialogHost()).toBeVisible();
    await collectionPage.expectItemDialogActionsVisible();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();
    await collectionPage.openSeriesMetadataActions();
    const responsePromise = page.waitForResponse(
      (response) => response.request().method() === 'DELETE' && response.url().includes('/tracking/seasons')
    );
    await collectionPage.getSeriesMetadataRemoveAllButton().click();
    await createMessageDialog(page).confirm('Series metadata');

    expect((await responsePromise).status()).toBe(200);
    await collectionPage.closeDialogByOverlay();
    await expect(collectionPage.getSeriesMetadataDialogHost()).toHaveCount(0);
    await expect(collectionPage.getItemDialogHost()).toBeVisible();
    await collectionPage.expectItemDialogActionsVisible();
    await collectionPage.getItemDialogManageCompletedEpisodesButton().click();
    await expect(collectionPage.getCompletedEpisodesNoMetadataMessage()).toBeVisible();
  });

  test('saves and restores episode titles in the metadata dialog', async ({ page }) => {
    await collectionPage.getListItems().filter({ hasText: seriesTitle }).click();
    await collectionPage.expectItemDialogActionsVisible();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();

    await collectionPage.getSeriesMetadataAddButton().click();
    await collectionPage.getSeriesMetadataEpisodeInputs().first().fill('2');

    await collectionPage.getSeriesMetadataEpisodeTitleToggles().first().click();
    await collectionPage.getSeriesMetadataEpisodeTitleInputs().nth(0).fill('Alpha');
    await collectionPage.getSeriesMetadataEpisodeTitleInputs().nth(1).fill('Beta');

    const responsePromise = page.waitForResponse(
      (response) => response.request().method() === 'PUT' && response.url().includes('/tracking/seasons')
    );
    await collectionPage.getSeriesMetadataSaveButton().click();
    expect((await responsePromise).status()).toBe(200);

    await collectionPage.expectItemDialogActionsVisible();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();

    await collectionPage.expandSeriesMetadataSeason(0);
    await collectionPage.getSeriesMetadataEpisodeTitleToggles().first().click();
    await expect(collectionPage.getSeriesMetadataEpisodeTitleInputs().nth(0)).toHaveValue('Alpha');
    await expect(collectionPage.getSeriesMetadataEpisodeTitleInputs().nth(1)).toHaveValue('Beta');
  });

  test('validates and saves a Unicode episode title without naming earlier episodes', async ({ page }) => {
    await collectionPage.getListItemByTitle(seriesTitle).click();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();
    await collectionPage.getSeriesMetadataAddButton().click();
    await collectionPage.getSeriesMetadataEpisodeInputs().first().fill('2');
    await collectionPage.getSeriesMetadataEpisodeTitleToggles().first().click();
    const second = collectionPage.getSeriesMetadataEpisodeTitleInputs().nth(1);
    const title = '📺'.repeat(1024);
    await second.fill(`${title}x`);
    await expect(second).toHaveAttribute('aria-invalid', 'true');
    await expect(collectionPage.getSeriesMetadataSaveButton()).toBeDisabled();
    await second.fill(title);
    await expect(second).not.toHaveAttribute('aria-invalid', 'true');
    const saving = page.waitForResponse(
      (response) => response.request().method() === 'PUT' && response.url().includes('/tracking/seasons')
    );
    await collectionPage.getSeriesMetadataSaveButton().click();
    const response = await saving;
    expect(response.status()).toBe(200);
    expect((await response.json()).data.seasons[0].titles).toEqual(['', title]);
  });

  test('shows no-metadata message when no metadata is set', async () => {
    await collectionPage.getListItems().filter({ hasText: seriesTitle }).click();
    await collectionPage.expectItemDialogActionsVisible();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();

    await expect(collectionPage.getSeriesMetadataNoMetadataMessage()).toBeVisible();
  });

  test('preserves a dirty draft on cancelled close and discards only after confirmation', async ({ page }) => {
    await collectionPage.getListItems().filter({ hasText: seriesTitle }).click();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();
    await collectionPage.getSeriesMetadataAddButton().click();
    await collectionPage.getSeriesMetadataEpisodeInputs().first().fill('4');
    await collectionPage.getSeriesMetadataCloseButton().click();
    await createMessageDialog(page).cancel();
    await expect(collectionPage.getSeriesMetadataEpisodeInputs().first()).toHaveValue('4');
    await expect(collectionPage.getSeriesMetadataCloseButton()).toBeFocused();
    await collectionPage.getSeriesMetadataCancelButton().click();
    await createMessageDialog(page).confirm();
    await expect(collectionPage.getSeriesMetadataDialogHost()).toHaveCount(0);
    await expect(collectionPage.getItemDialogHost()).toBeVisible();
    await collectionPage.openItemActions();
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();
    await expect(collectionPage.getSeriesMetadataNoMetadataMessage()).toBeVisible();
  });

  test('waits for a delayed season read and confirms a reduction before pruning saved progress', async ({
    page,
    api,
  }) => {
    await seedSeriesTracking(api, imdbId, {
      seasons: [{ season: 1, episodes: 3 }],
    });
    await seedSeriesTracking(api, imdbId, {
      completedEpisodes: [{ season: 1, episode: 3 }],
    });
    let releaseRead!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const seasonsPath = `**/api/v1/collection-items/omdb/${imdbId}/tracking/seasons*`;
    await page.route(
      seasonsPath,
      async (route) => {
        await pending;
        await route.continue();
      },
      { times: 1 }
    );
    try {
      const read = page.waitForRequest(seasonsPath);
      await collectionPage.getListItems().filter({ hasText: seriesTitle }).click();
      await read;
      await collectionPage.openItemActions();
      await expect(collectionPage.getItemDialogManageSeriesMetadataButton()).toHaveCount(0);
    } finally {
      releaseRead();
    }
    await collectionPage.getItemDialogManageSeriesMetadataButton().click();
    await collectionPage.expandSeriesMetadataSeason(0);
    await expect(collectionPage.getSeriesMetadataEpisodeInputs().first()).toHaveValue('3');
    await collectionPage.getSeriesMetadataEpisodeInputs().first().fill('1');
    await expect(collectionPage.getSeriesMetadataProgressWarning()).toBeVisible();
    await collectionPage.getSeriesMetadataSaveButton().click();
    await createMessageDialog(page).cancel();
    await expect(collectionPage.getSeriesMetadataEpisodeInputs().first()).toHaveValue('1');
    const unchanged = await api.request('GET', `/api/v1/collection-items/omdb/${imdbId}/tracking/completed-episodes`);
    expect((await unchanged.json()).data.completedEpisodes).toEqual([{ season: 1, episode: 3 }]);
    const saved = page.waitForResponse(
      (response) => response.request().method() === 'PUT' && response.url().includes('/tracking/seasons')
    );
    await collectionPage.getSeriesMetadataSaveButton().click();
    await createMessageDialog(page).confirm('Series metadata');
    expect((await saved).status()).toBe(200);
    await expect(collectionPage.getSeriesMetadataDialogHost()).toHaveCount(0);
    const reduced = await api.request('GET', `/api/v1/collection-items/omdb/${imdbId}/tracking/completed-episodes`);
    expect((await reduced.json()).data.completedEpisodes).toEqual([]);
  });
});
