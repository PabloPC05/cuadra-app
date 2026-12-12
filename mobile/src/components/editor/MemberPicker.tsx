// Member list shown for the two sides of a payment ("De" / "Para").

import { PickerSheet } from './PickerSheet';
import { Avatar, Row, Section } from '@/components/ui';
import type { Member } from '@/lib/domain';

export interface MemberPickerProps {
  visible: boolean;
  title: string;
  members: Member[];
  value: string;
  onSelect: (memberId: string) => void;
  onClose: () => void;
}

export function MemberPicker({ visible, title, members, value, onSelect, onClose }: MemberPickerProps) {
  return (
    <PickerSheet visible={visible} title={title} onClose={onClose}>
      <Section separatorInset={60}>
        {members.map((member) => (
          <Row
            key={member.id}
            title={member.name}
            subtitle={member.archived ? 'Archivado' : undefined}
            leading={<Avatar member={member} size={32} />}
            checked={member.id === value}
            onPress={() => {
              onSelect(member.id);
              onClose();
            }}
          />
        ))}
      </Section>
    </PickerSheet>
  );
}
