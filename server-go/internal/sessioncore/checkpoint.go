package sessioncore

// ValidateContextCheckpoint mirrors contextCheckpointSchema in contextSchema.ts
// without the fields added by context_checkpoint events (type, reason, time).
func ValidateContextCheckpoint(value any) bool {
	return validateContextObject(value, &contextCheckpointObject)
}

// ContextCheckpointFieldNames returns the ordered fields of
// contextCheckpointSchema for the session event pin test.
func ContextCheckpointFieldNames() []string {
	names := make([]string, len(contextCheckpointObject.fields))
	for i, field := range contextCheckpointObject.fields {
		names[i] = field.name
	}
	return names
}
