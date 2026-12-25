{{- define "chatstage.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "chatstage.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "chatstage.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | quote }}
app.kubernetes.io/name: {{ include "chatstage.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "chatstage.selectorLabels" -}}
app.kubernetes.io/name: {{ include "chatstage.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "chatstage.pvcName" -}}
{{- if .Values.persistence.existingClaim -}}
{{- .Values.persistence.existingClaim -}}
{{- else -}}
{{- printf "%s-data" (include "chatstage.fullname" .) -}}
{{- end -}}
{{- end -}}

{{- define "chatstage.image" -}}
{{- if .Values.image.digest -}}
{{- printf "%s@%s" .Values.image.repository .Values.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.image.repository .Values.image.tag -}}
{{- end -}}
{{- end -}}

{{- define "chatstage.publicUrl" -}}
{{- if .Values.config.publicUrl -}}
{{- .Values.config.publicUrl -}}
{{- else if .Values.ingress.enabled -}}
{{- printf "https://%s" .Values.ingress.host -}}
{{- else if .Values.config.enableHttps -}}
{{- printf "https://%s.%s.svc:%v" (include "chatstage.fullname" .) .Release.Namespace .Values.service.httpsPort -}}
{{- else -}}
{{- printf "http://%s.%s.svc:%v" (include "chatstage.fullname" .) .Release.Namespace .Values.service.port -}}
{{- end -}}
{{- end -}}

{{- define "chatstage.tlsNames" -}}
{{- $full := include "chatstage.fullname" . -}}
{{- $ns := .Release.Namespace -}}
{{- $names := list "localhost" "127.0.0.1" $full (printf "%s.%s" $full $ns) (printf "%s.%s.svc" $full $ns) (printf "%s.%s.svc.cluster.local" $full $ns) -}}
{{- if .Values.config.tlsNames -}}
{{- range (splitList "," .Values.config.tlsNames) -}}
{{- $entry := trim . -}}
{{- if $entry -}}
{{- $names = append $names $entry -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- join "," (uniq $names) -}}
{{- end -}}

{{- define "chatstage.outboundHosts" -}}
{{- if .Values.config.outboundHosts -}}
{{- .Values.config.outboundHosts -}}
{{- else if .Values.application.service -}}
{{- $svc := .Values.application.service -}}
{{- $appNs := default .Release.Namespace .Values.application.namespace -}}
{{- if eq $appNs .Release.Namespace -}}
{{- printf "%s,%s.%s.svc,%s.%s.svc.cluster.local" $svc $svc $appNs $svc $appNs -}}
{{- else -}}
{{- printf "%s.%s.svc,%s.%s.svc.cluster.local" $svc $appNs $svc $appNs -}}
{{- end -}}
{{- else if .Values.application.namespace -}}
{{- $appNs := .Values.application.namespace -}}
{{- printf "*.%s.svc,*.%s.svc.cluster.local" $appNs $appNs -}}
{{- else -}}
{{- printf "*.%s.svc,*.%s.svc.cluster.local" .Release.Namespace .Release.Namespace -}}
{{- end -}}
{{- end -}}
