import React, { type JSX, useCallback } from 'react';
import Link from 'next/link';
import { pathUtils } from '@growi/core/dist/utils';
import { useTranslation } from 'next-i18next';
import urljoin from 'url-join';

import { useGrowiAppIdForGrowiCloud, useGrowiCloudUri } from '~/states/global';

import styles from './AdminNavigation.module.scss';

const moduleClass = styles['admin-navigation'];

const MenuLabel = ({ menu }: { menu: string }) => {
  const { t } = useTranslation(['admin', 'commons']);

  switch (menu) {
    case 'app':
      return (
        <>
          <span className="material-symbols-outlined me-1">settings</span>
          {t('headers.app_settings', { ns: 'commons' })}
        </>
      );
    case 'security':
      return (
        <>
          <span className="material-symbols-outlined me-1">shield</span>
          {t('security_settings.security_settings')}
        </>
      );
    case 'markdown':
      return (
        <>
          <span className="material-symbols-outlined me-1">note</span>
          {t('markdown_settings.markdown_settings')}
        </>
      );
    case 'customize':
      return (
        <>
          <span className="material-symbols-outlined me-1">construction</span>
          {t('customize_settings.customize_settings')}
        </>
      );
    case 'ai':
      return (
        <>
          {/* fs-6: .growi-custom-icons defaults to font-size 0.8em, too small
              next to the sibling .material-symbols-outlined icons (1.5em).
              width: material glyphs are square (1.5em font-size × 1em advance
              = a 1.5rem box) while growi_ai is narrower, which would make it
              sit left of the other icons — the fixed 1.5rem-wide centered box
              gives it the same footprint so icon centers and label starts
              line up. top: the growi_ai glyph hangs lower on the baseline
              than the material glyphs, so nudge it up to optically align
              with the label text. */}
          <span
            className="growi-custom-icons fs-6 align-middle me-1 d-inline-block text-center position-relative"
            style={{ width: '1.5rem', top: '-0.1em' }}
          >
            growi_ai
          </span>
          {t('ai_settings.ai_settings')}
        </>
      );
    case 'change-proposal':
      return (
        <>
          <span className="material-symbols-outlined me-1">rate_review</span>
          {t('change_proposal_settings.change_proposal_settings')}
        </>
      );
    case 'importer':
      return (
        <>
          <span className="material-symbols-outlined me-1">cloud_upload</span>
          {t('importer_management.import_data')}
        </>
      );
    case 'export':
      return (
        <>
          <span className="material-symbols-outlined me-1">cloud_download</span>
          {t('export_management.export_archive_data')}
        </>
      );
    case 'data-transfer':
      return (
        <>
          <span className="material-symbols-outlined me-1">flight</span>
          {t('g2g_data_transfer.data_transfer', { ns: 'commons' })}
        </>
      );
    case 'notification':
      return (
        <>
          <span className="material-symbols-outlined me-1">notifications</span>
          {t('external_notification.external_notification')}
        </>
      );
    case 'slack-integration':
      return (
        <>
          <span className="material-symbols-outlined me-1">shuffle</span>
          {t('slack_integration.slack_integration')}
        </>
      );
    case 'slack-integration-legacy':
      return (
        <>
          <span className="material-symbols-outlined me-1">shuffle</span>
          {t('slack_integration_legacy.slack_integration_legacy')}
        </>
      );
    case 'chat-integration':
      return (
        <>
          <span className="material-symbols-outlined me-1">forum</span>
          Chat Integration
        </>
      );
    case 'users':
      return (
        <>
          <span className="material-symbols-outlined me-1">person</span>
          {t('user_management.user_management')}
        </>
      );
    case 'user-groups':
      return (
        <>
          <span className="material-symbols-outlined me-1">group</span>
          {t('user_group_management.user_group_management')}
        </>
      );
    case 'audit-log':
      return (
        <>
          <span className="material-symbols-outlined me-1">feed</span>
          {t('audit_log_management.audit_log')}
        </>
      );
    case 'vault':
      return (
        <>
          <span className="material-symbols-outlined me-1">database</span>
          GROWI Vault
        </>
      );
    case 'plugins':
      return (
        <>
          <span className="material-symbols-outlined me-1">extension</span>
          {t('plugins.plugins')}
        </>
      );
    case 'search':
      return (
        <>
          <span className="material-symbols-outlined me-1">search</span>
          {t('elasticsearch_management')}
        </>
      );
    case 'cloud':
      return (
        <>
          <span className="material-symbols-outlined me-1">tab_move</span>
          {t('cloud_setting_management.to_cloud_settings')}{' '}
        </>
      );
    default:
      return (
        <>
          <span className="material-symbols-outlined me-1">home</span>
          {t('wiki_management_homepage')}
        </>
      );
  }
};

type MenuLinkProps = {
  menu: string;
  isListGroupItems: boolean;
  isRoot?: boolean;
  isActive?: boolean;
};

const MenuLink = ({
  menu,
  isRoot,
  isListGroupItems,
  isActive,
}: MenuLinkProps) => {
  const pageTransitionClassName = isListGroupItems
    ? 'list-group-item list-group-item-action rounded border-0'
    : 'dropdown-item px-3 py-2';

  const href = isRoot ? '/admin' : urljoin('/admin', menu);

  return (
    <Link
      href={href}
      className={`${pageTransitionClassName} ${isActive ? 'active' : ''}`}
    >
      <MenuLabel menu={menu} />
    </Link>
  );
};

export const AdminNavigation = (): JSX.Element => {
  const { t } = useTranslation('admin');
  const pathname = window.location.pathname;

  const growiCloudUri = useGrowiCloudUri();
  const growiAppIdForGrowiCloud = useGrowiAppIdForGrowiCloud();

  const isActiveMenu = useCallback(
    (path: string | string[]) => {
      const paths = Array.isArray(path) ? path : [path];

      return paths.some((path) => {
        const basisPath = pathUtils.normalizePath(urljoin('/admin', path));
        const basisParentPath = pathUtils.addTrailingSlash(basisPath);

        return pathname === basisPath || pathname.startsWith(basisParentPath);
      });
    },
    [pathname],
  );

  const getListGroupItemOrDropdownItemList = useCallback(
    (isListGroupItems: boolean) => {
      return (
        <>
          {growiCloudUri != null && growiAppIdForGrowiCloud != null && (
            <>
              <a
                href={`${growiCloudUri}/my/apps/${growiAppIdForGrowiCloud}`}
                className="list-group-item list-group-item-action border-0 round-corner"
                target="_blank"
                rel="noopener noreferrer"
              >
                <MenuLabel menu="cloud" />
              </a>
              <hr />
            </>
          )}

          <MenuLink
            menu="home"
            isListGroupItems={isListGroupItems}
            isActive={pathname === '/admin'}
            isRoot
          />

          <hr />

          <MenuLink
            menu="app"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/app')}
          />
          <MenuLink
            menu="security"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/security')}
          />
          <MenuLink
            menu="markdown"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/markdown')}
          />
          <MenuLink
            menu="customize"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/customize')}
          />
          <MenuLink
            menu="plugins"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/plugins')}
          />
          <MenuLink
            menu="ai"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/ai')}
          />
          <MenuLink
            menu="change-proposal"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/change-proposal')}
          />

          <hr />

          <small className="fw-bold ms-3 mt-4 text-secondary">
            {t('admin_navigation.section_users')}
          </small>
          <MenuLink
            menu="users"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/users')}
          />
          <MenuLink
            menu="user-groups"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu(['/user-groups', 'user-group-detail'])}
          />
          <MenuLink
            menu="audit-log"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/audit-log')}
          />

          <hr />

          <small className="fw-bold ms-3 mt-4 text-secondary">
            {t('admin_navigation.section_data')}
          </small>
          <MenuLink
            menu="search"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/search')}
          />
          <MenuLink
            menu="importer"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/importer')}
          />
          <MenuLink
            menu="export"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/export')}
          />
          <MenuLink
            menu="data-transfer"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/data-transfer')}
          />
          <MenuLink
            menu="vault"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/vault')}
          />

          <hr />

          <small className="fw-bold ms-3 mt-4 text-secondary">
            {t('admin_navigation.section_external_notifications')}
          </small>
          <MenuLink
            menu="notification"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu(['/notification', '/global-notification'])}
          />
          <MenuLink
            menu="slack-integration"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/slack-integration')}
          />
          <MenuLink
            menu="slack-integration-legacy"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/slack-integration-legacy')}
          />
          <MenuLink
            menu="chat-integration"
            isListGroupItems={isListGroupItems}
            isActive={isActiveMenu('/chat-integration')}
          />
        </>
      );
    },
    [growiAppIdForGrowiCloud, growiCloudUri, isActiveMenu, pathname, t],
  );

  return (
    <React.Fragment>
      {/* List group */}
      <div className={`list-group ${moduleClass} sticky-top d-none d-lg-block`}>
        {getListGroupItemOrDropdownItemList(true)}
      </div>

      {/* Dropdown */}
      <div className="dropdown d-block d-lg-none mb-5">
        <button
          className="btn btn-outline-primary btn-lg dropdown-toggle col-12 text-end"
          type="button"
          id="dropdown-admin-navigation"
          data-display="static"
          data-bs-toggle="dropdown"
          aria-haspopup="true"
          aria-expanded="false"
        >
          <span className="float-start">
            {pathname === '/admin' && <MenuLabel menu="home" />}
            {isActiveMenu('/app') && <MenuLabel menu="app" />}
            {isActiveMenu('/security') && <MenuLabel menu="security" />}
            {isActiveMenu('/markdown') && <MenuLabel menu="markdown" />}
            {isActiveMenu('/customize') && <MenuLabel menu="customize" />}
            {isActiveMenu('/ai') && <MenuLabel menu="ai" />}
            {isActiveMenu('/change-proposal') && (
              <MenuLabel menu="change-proposal" />
            )}
            {isActiveMenu('/importer') && <MenuLabel menu="importer" />}
            {isActiveMenu('/export') && <MenuLabel menu="export" />}
            {isActiveMenu(['/notification', '/global-notification']) && (
              <MenuLabel menu="notification" />
            )}
            {isActiveMenu('/slack-integration') && (
              <MenuLabel menu="slack-integration" />
            )}
            {isActiveMenu('/chat-integration') && (
              <MenuLabel menu="chat-integration" />
            )}
            {isActiveMenu('/users') && <MenuLabel menu="users" />}
            {isActiveMenu(['/user-groups', 'user-group-detail']) && (
              <MenuLabel menu="user-groups" />
            )}
            {isActiveMenu('/search') && <MenuLabel menu="search" />}
            {isActiveMenu('/audit-log') && <MenuLabel menu="audit-log" />}
            {isActiveMenu('/vault') && <MenuLabel menu="vault" />}
            {isActiveMenu('/plugins') && <MenuLabel menu="plugins" />}
            {isActiveMenu('/data-transfer') && (
              <MenuLabel menu="data-transfer" />
            )}
          </span>
        </button>
        <div
          className="dropdown-menu"
          role="menu"
          aria-labelledby="dropdown-admin-navigation"
        >
          {getListGroupItemOrDropdownItemList(false)}
        </div>
      </div>
    </React.Fragment>
  );
};
