import { VariableInfo } from '@iqbspecs/variable-info/variable-info.interface';
import type { VariableInfoInput, VariableInfoV2 } from '@iqb/responses/variable-info';
import type { DerivedVariable } from '../../../../../../../api-dto/files/replay-variables';
import type { SchemerConfig } from './schemer-config.interface';
import type { SchemerReadyMessage, SchemerSessionMessage } from '../../../core/services/post-message-types';

// Unit XML can supply a pipe-separated list, returned by the file API as strings.
export type SchemeVariable = Omit<VariableInfoInput, 'values'> & {
  values?: VariableInfoInput['values'] | readonly string[];
};

// Older modules may omit metadata or send the object instead of serialized JSON.
export type VosReadyNotification = SchemerReadyMessage;

export type SchemerVariableV4 = Pick<VariableInfoV2, 'id' | 'type'> &
Partial<Omit<VariableInfoV2, 'id' | 'type' | 'values'>> & {
  values?: { value: string | number | boolean; label?: string }[];
};

interface StartCommand extends SchemerSessionMessage {
  type: 'vosStartCommand';
  codingScheme: string;
  codingSchemeType: string;
}

export type VosStartCommand = StartCommand & (
  { schemerConfig: SchemerConfig; variables: VariableInfo[] } |
  { schemerConfig?: never; variables: SchemerVariableV4[] }
);

export interface VosSchemeChangedNotification extends SchemerSessionMessage {
  type: 'vosSchemeChangedNotification';
  codingScheme: string;
  derivedVariables?: DerivedVariable[];
  // Required for API 4, optional for legacy notifications.
  timeStamp?: string;
}

export interface VosGetSchemeRequest extends SchemerSessionMessage {
  type: 'vosGetSchemeRequest';
}

export interface VosReadNotification extends SchemerSessionMessage {
  type: 'vosReadNotification';
  message?: string;
}

export type VosMessage =
  | VosReadyNotification
  | VosStartCommand
  | VosSchemeChangedNotification
  | VosGetSchemeRequest
  | VosReadNotification;
