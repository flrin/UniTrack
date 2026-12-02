import type { RosterStudent } from '../types/roster'
import './StudentRoster.css'

interface Props {
  students: RosterStudent[]
  onOverride?: (studentId: string) => void
}

function StudentRoster({ students, onOverride }: Props) {
  return (
    <div className="roster">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Group</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {students.map((student) => (
            <tr key={student.id}>
              <td>{student.name}</td>
              <td>{student.group}</td>
              <td>
                <span
                  className={
                    student.status === 'Present'
                      ? 'badge present'
                      : student.status === 'Pending'
                      ? 'badge pending'
                      : 'badge left'
                  }
                >
                  {student.status}
                </span>
                {student.override && (
                  <span
                    className="badge"
                    style={{
                      marginLeft: 6,
                      fontSize: 11,
                      background: '#e2e8f0',
                      color: '#334155',
                    }}
                  >
                    Overridden
                  </span>
                )}
              </td>
              <td>
                <button
                  type="button"
                  onClick={() => onOverride?.(student.id)}
                >
                  Manual Override
                </button>
              </td>
            </tr>
          ))}
          {students.length === 0 && (
            <tr>
              <td
                colSpan={4}
                style={{ textAlign: 'center', padding: '16px', color: '#64748b' }}
              >
                No students enrolled in this class.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

export default StudentRoster
