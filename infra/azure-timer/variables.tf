variable "resource_group_name" {
  description = "Existing Azure resource group assigned to this candidate."
  type        = string
}

variable "location" {
  description = "Azure region where the tested Linux Consumption plan is available."
  type        = string
}

variable "function_app_name" {
  description = "Unique name for the tenant publishing timer."
  type        = string
}

variable "storage_account_name" {
  description = "Unique Azure Storage account name for Functions host state."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9]{3,24}$", var.storage_account_name))
    error_message = "Specify a 3–24 character lowercase alphanumeric Azure Storage name."
  }
}

variable "schedule" {
  description = "Initial six-field UTC Azure Functions NCRONTAB schedule."
  type        = string
  validation {
    condition     = can(regex("^[-0-9*/,]+( +[-0-9*/,]+){5}$", trimspace(var.schedule)))
    error_message = "Specify six numeric NCRONTAB fields separated by spaces."
  }
}
