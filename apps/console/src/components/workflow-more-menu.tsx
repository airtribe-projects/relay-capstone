import { Menu } from '@base-ui/react/menu';
import type { JSX } from 'react';
import { hrefFor } from '../app/router.js';
import { MENU_ITEM, MENU_POPUP } from './card.js';
import { buttonClass } from './button.js';
import { Ellipsis, ICON } from './icons.js';

/**
 * The preview's "…" beside a workflow's header actions (D-3315): the pages about this workflow
 * that aren't its main actions, so the header keeps the preview's two buttons and a menu.
 */
export function WorkflowMoreMenu(props: { workflowId: string }): JSX.Element {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className={buttonClass('ghost', 'px-0! size-8')} title="More actions">
        <Ellipsis {...ICON} size={16} />
        <span className="sr-only">More actions</span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="z-20">
          <Menu.Popup className={MENU_POPUP}>
            <Menu.LinkItem
              className={MENU_ITEM}
              href={hrefFor({ name: 'runs', workflowId: props.workflowId })}
            >
              Runs of this workflow
            </Menu.LinkItem>
            <Menu.LinkItem
              className={MENU_ITEM}
              href={hrefFor({ name: 'workflow_tests', workflowId: props.workflowId })}
            >
              Test cases
            </Menu.LinkItem>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
