package shell

// Flush runs one outbound flush now (the loop does it every FlushEvery).
func (s *Shell) Flush() { s.flush() }

// SyncStatus runs one status check now (the loop does it every StatusEvery).
func (s *Shell) SyncStatus() { s.syncStatus() }
