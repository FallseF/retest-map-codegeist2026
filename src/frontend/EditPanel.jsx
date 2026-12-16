import React, { useState } from 'react';
import {
  Button, ButtonGroup, DynamicTable, Heading, HelperMessage, Inline, Label, Modal, ModalBody, ModalFooter, ModalHeader,
  ModalTitle, ModalTransition, Select, Stack, Text, Textfield,
} from '@forge/react';

const splitList = (text) => text.split(',').map((item) => item.trim()).filter(Boolean);

const DependencySelect = ({ id, components, value, onChange }) => {
  const options = components.map((component) => ({ value: component.id, label: component.name }));
  const known = new Map(options.map((option) => [option.value, option]));
  return (
    <Select
      inputId={id}
      isMulti
      options={options}
      defaultValue={value.map((item) => known.get(item) ?? { value: item, label: `${item} (not registered)` })}
      onChange={(selected) => onChange((selected ?? []).map((option) => option.value))}
    />
  );
};

const Field = ({ id, label, help = '', value, onChange, maxLength = 80 }) => (
  <Stack>
    <Label labelFor={id}>{label}</Label>
    <Textfield id={id} defaultValue={value} maxLength={maxLength} onChange={(event) => onChange(event.target.value)} />
    {help && <HelperMessage>{help}</HelperMessage>}
  </Stack>
);

const FormModal = ({ title, busy, canSave, onSave, onClose, children }) => (
  <Modal onClose={onClose}>
    <ModalHeader><ModalTitle>{title}</ModalTitle></ModalHeader>
    <ModalBody><Stack space="space.200">{children}</Stack></ModalBody>
    <ModalFooter>
      <Button appearance="subtle" onClick={onClose}>Cancel</Button>
      <Button appearance="primary" isDisabled={busy || !canSave} onClick={onSave}>Save</Button>
    </ModalFooter>
  </Modal>
);

const ComponentForm = ({ record, component, busy, onSave, onClose }) => {
  const [draft, setDraft] = useState({
    name: component?.name ?? '',
    currentRevision: component?.currentRevision ?? '',
    candidates: component?.candidateRevisions.join(', ') ?? '',
    dependsOn: component?.dependsOn ?? [],
  });
  const set = (field) => (value) => setDraft((previous) => ({ ...previous, [field]: value }));
  return (
    <FormModal
      title={component ? `Edit ${component.name}` : 'Add component'}
      busy={busy}
      canSave={Boolean(draft.name.trim() && draft.currentRevision.trim())}
      onClose={onClose}
      onSave={() =>
        onSave({
          id: component?.id,
          name: draft.name,
          currentRevision: draft.currentRevision,
          candidateRevisions: splitList(draft.candidates),
          dependsOn: draft.dependsOn,
        })
      }
    >
      <Field id="component-name" label="Name" value={draft.name} onChange={set('name')} />
      <Field id="component-revision" label="Current revision" maxLength={40} value={draft.currentRevision} onChange={set('currentRevision')} />
      <Field
        id="component-candidates"
        label="Planned revisions"
        help="Separate several with commas. They become one-click targets."
        maxLength={300}
        value={draft.candidates}
        onChange={set('candidates')}
      />
      <Stack>
        <Label labelFor="component-depends">Built on</Label>
        <DependencySelect
          id="component-depends"
          components={record.components.filter((candidate) => candidate.id !== component?.id)}
          value={draft.dependsOn}
          onChange={set('dependsOn')}
        />
        <HelperMessage>A change to any of these also affects this component.</HelperMessage>
      </Stack>
    </FormModal>
  );
};

const TestForm = ({ record, test, busy, onSave, onClose }) => {
  const [draft, setDraft] = useState({
    name: test?.name ?? '',
    procedureRevision: test?.procedureRevision ?? 'v1',
    dependsOn: test?.dependsOn ?? [],
  });
  const set = (field) => (value) => setDraft((previous) => ({ ...previous, [field]: value }));
  return (
    <FormModal
      title={test ? `Edit ${test.name}` : 'Add test'}
      busy={busy}
      canSave={Boolean(draft.name.trim() && draft.procedureRevision.trim())}
      onClose={onClose}
      onSave={() => onSave({ id: test?.id, ...draft })}
    >
      <Field id="test-name" label="Name" value={draft.name} onChange={set('name')} />
      <Stack>
        <Label labelFor="test-depends">Uses</Label>
        <DependencySelect id="test-depends" components={record.components} value={draft.dependsOn} onChange={set('dependsOn')} />
        <HelperMessage>List what the test touches directly. Deeper dependencies are followed automatically.</HelperMessage>
      </Stack>
      <Field
        id="test-procedure"
        label="Procedure revision"
        help="Raising it marks earlier results Unknown until someone confirms they still apply."
        maxLength={40}
        value={draft.procedureRevision}
        onChange={set('procedureRevision')}
      />
    </FormModal>
  );
};

const ConfirmDelete = ({ title, text, busy, onConfirm, onClose }) => (
  <Modal onClose={onClose}>
    <ModalHeader><ModalTitle>{title}</ModalTitle></ModalHeader>
    <ModalBody><Text>{text}</Text></ModalBody>
    <ModalFooter>
      <Button appearance="subtle" onClick={onClose}>Cancel</Button>
      <Button appearance="danger" isDisabled={busy} onClick={onConfirm}>Delete</Button>
    </ModalFooter>
  </Modal>
);

const head = (labels) => ({ cells: labels.map((label) => ({ key: label, content: label })) });

const RowActions = ({ onEdit, onDelete }) => (
  <ButtonGroup label="Row actions">
    <Button spacing="compact" onClick={onEdit}>Edit</Button>
    <Button spacing="compact" appearance="subtle" onClick={onDelete}>Delete</Button>
  </ButtonGroup>
);

export const EditPanel = ({ record, busy, call }) => {
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  const nameOf = (id) => record.components.find((component) => component.id === id)?.name ?? `${id} (not registered)`;
  const submit = (name) => async (values) => {
    if (await call(name, values)) close();
  };

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Inline spread="space-between" alignBlock="center">
          <Heading as="h3" size="small">Components</Heading>
          <Button iconBefore="add" onClick={() => setDialog({ type: 'component' })}>Add component</Button>
        </Inline>
        {record.components.length === 0 ? (
          <Text color="color.text.subtle">Start with the fixture, rig or instrument that may change.</Text>
        ) : (
          <DynamicTable
            label="Components"
            head={head(['Name', 'Current', 'Planned', 'Built on', 'Edit'])}
            rows={record.components.map((component) => ({
              key: component.id,
              cells: [
                { key: 'Name', content: <Text>{component.name}</Text> },
                { key: 'Current', content: <Text>{component.currentRevision}</Text> },
                { key: 'Planned', content: <Text>{component.candidateRevisions.join(', ') || 'None'}</Text> },
                { key: 'Built on', content: <Text>{component.dependsOn.map(nameOf).join(', ') || 'Nothing'}</Text> },
                {
                  key: 'Edit',
                  content: (
                    <RowActions
                      onEdit={() => setDialog({ type: 'component', item: component })}
                      onDelete={() => setDialog({ type: 'deleteComponent', item: component })}
                    />
                  ),
                },
              ],
            }))}
          />
        )}
      </Stack>

      <Stack space="space.100">
        <Inline spread="space-between" alignBlock="center">
          <Heading as="h3" size="small">Tests</Heading>
          <Button iconBefore="add" onClick={() => setDialog({ type: 'test' })}>Add test</Button>
        </Inline>
        {record.tests.length === 0 ? (
          <Text color="color.text.subtle">Add a test and choose the components it uses.</Text>
        ) : (
          <DynamicTable
            label="Tests"
            head={head(['Name', 'Uses', 'Procedure', 'Results', 'Edit'])}
            rows={record.tests.map((test) => ({
              key: test.id,
              cells: [
                { key: 'Name', content: <Text>{test.name}</Text> },
                { key: 'Uses', content: <Text>{test.dependsOn.map(nameOf).join(', ') || 'Nothing declared'}</Text> },
                { key: 'Procedure', content: <Text>{test.procedureRevision}</Text> },
                { key: 'Results', content: <Text>{String(record.evidence.filter((item) => item.testId === test.id).length)}</Text> },
                {
                  key: 'Edit',
                  content: (
                    <RowActions
                      onEdit={() => setDialog({ type: 'test', item: test })}
                      onDelete={() => setDialog({ type: 'deleteTest', item: test })}
                    />
                  ),
                },
              ],
            }))}
          />
        )}
      </Stack>

      <ModalTransition>
        {dialog?.type === 'component' && (
          <ComponentForm record={record} component={dialog.item} busy={busy} onSave={submit('saveComponent')} onClose={close} />
        )}
        {dialog?.type === 'test' && (
          <TestForm record={record} test={dialog.item} busy={busy} onSave={submit('saveTest')} onClose={close} />
        )}
        {dialog?.type === 'deleteComponent' && (
          <ConfirmDelete
            title={`Delete ${dialog.item.name}?`}
            text="Tests that still refer to it become Unknown until you update them. Recorded results are kept, but a component added later starts without them, even under the same name."
            busy={busy}
            onClose={close}
            onConfirm={() => submit('deleteComponent')({ id: dialog.item.id })}
          />
        )}
        {dialog?.type === 'deleteTest' && (
          <ConfirmDelete
            title={`Delete ${dialog.item.name}?`}
            text="Its recorded results are deleted as well. A linked Jira work item is not touched."
            busy={busy}
            onClose={close}
            onConfirm={() => submit('deleteTest')({ id: dialog.item.id })}
          />
        )}
      </ModalTransition>
    </Stack>
  );
};
