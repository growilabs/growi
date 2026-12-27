import React, { type JSX, useState } from 'react';
import { Disable } from 'react-disable';
import type { UncontrolledTooltipProps } from 'reactstrap';
import {
  PopoverBody,
  UncontrolledPopover,
  UncontrolledTooltip,
} from 'reactstrap';

type NotAvailableProps = {
  children: JSX.Element;
  isDisabled: boolean;
  title: string | JSX.Element;
  classNamePrefix?: string;
  placement?: UncontrolledTooltipProps['placement'];
};

export const NotAvailable = ({
  children,
  isDisabled,
  title,
  classNamePrefix = 'grw-not-available',
  placement = 'top',
}: NotAvailableProps): JSX.Element => {
  // Must stay stable across re-renders: reactstrap looks the target up during render,
  // before a new id would be committed to the DOM, and throws (#12544)
  const [id] = useState(
    () => `${classNamePrefix}-${Math.random().toString(32).substring(2)}`,
  );

  if (!isDisabled) {
    return children;
  }

  return (
    <>
      <div id={id}>
        <Disable disabled={isDisabled}>{children}</Disable>
      </div>
      {typeof title === 'string' ? (
        <UncontrolledTooltip placement={placement} target={id}>
          {title}
        </UncontrolledTooltip>
      ) : (
        <UncontrolledPopover trigger="hover" placement={placement} target={id}>
          <PopoverBody>{title}</PopoverBody>
        </UncontrolledPopover>
      )}
    </>
  );
};
