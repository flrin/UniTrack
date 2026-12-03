import { useState } from 'react'
import { createClassResource, uploadResourceFile } from '../services/resourceService'
import type { CourseResource, ResourceType } from '../types/resources'
import { RESOURCE_TYPE_LABELS } from '../types/resources'
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  MAX_RESOURCE_DESCRIPTION_LENGTH,
  MAX_RESOURCE_TITLE_LENGTH,
  buildResourceInput,
  checkResourceFile,
  resourceTypesFor,
  validateResourceDraft,
} from '../utils/resources'
import './Resources.css'

interface Props {
  classId: string
  role: 'teacher' | 'student'
  onCreated: (item: CourseResource) => void
}

/** Adds a file, a link, or both to one class date. The file uploads first, then the resource is created. */
export default function ResourceComposer({ classId, role, onCreated }: Props) {
  const types = resourceTypesFor(role)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [resourceType, setResourceType] = useState<ResourceType>(types[0])
  const [externalUrl, setExternalUrl] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async () => {
    const draft = { title, description, resourceType, externalUrl }
    // Check everything before uploading, so a rejected form never leaves an orphan file behind.
    const formError = validateResourceDraft(draft, role, file !== null)
    if (formError) {
      setError(formError)
      return
    }
    if (file) {
      const fileError = checkResourceFile(file)
      if (fileError) {
        setError(fileError)
        return
      }
    }

    setBusy(true)
    setError(null)
    try {
      const storedFileId = file ? (await uploadResourceFile(file)).file_id : null
      const built = buildResourceInput(draft, role, storedFileId)
      if (!built.ok) throw new Error(built.error)
      const saved = await createClassResource(classId, built.input)
      setTitle('')
      setDescription('')
      setExternalUrl('')
      setFile(null)
      onCreated(saved)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="resource-composer"
      onSubmit={(event) => {
        event.preventDefault()
        void handleSubmit()
      }}
    >
      <label className="resource-field">
        <span>Title</span>
        <input
          maxLength={MAX_RESOURCE_TITLE_LENGTH}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="e.g. Lab 3 solutions"
          type="text"
          value={title}
        />
      </label>
      <label className="resource-field">
        <span>Type</span>
        <select onChange={(event) => setResourceType(event.target.value as ResourceType)} value={resourceType}>
          {types.map((type) => (
            <option key={type} value={type}>
              {RESOURCE_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
      </label>
      <label className="resource-field">
        <span>File (optional)</span>
        <input
          accept={ALLOWED_UPLOAD_EXTENSIONS.join(',')}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          type="file"
        />
      </label>
      <label className="resource-field">
        <span>Or a link (optional)</span>
        <input
          onChange={(event) => setExternalUrl(event.target.value)}
          placeholder="https://..."
          type="url"
          value={externalUrl}
        />
      </label>
      <label className="resource-field">
        <span>Description (optional)</span>
        <textarea
          maxLength={MAX_RESOURCE_DESCRIPTION_LENGTH}
          onChange={(event) => setDescription(event.target.value)}
          rows={2}
          value={description}
        />
      </label>
      {error && <p className="teams-panel-error" role="alert">{error}</p>}
      <div>
        <button className="teams-primary-button" disabled={busy} type="submit">
          {busy ? 'Saving…' : 'Add material'}
        </button>
      </div>
    </form>
  )
}
