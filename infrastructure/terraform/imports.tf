import {
  to = aws_instance.techops
  id = "i-0b3c6a62b2ce1fd3a"
}

# Security group
import {
  to = aws_security_group.techops
  id = "sg-0ee234eb7ccd6f7d3"
}

# HTTP
import {
  to = aws_vpc_security_group_ingress_rule.http
  id = "sgr-0a2ecb34933e59c70"
}

# HTTPS
import {
  to = aws_vpc_security_group_ingress_rule.https
  id = "sgr-0d1e0be55327bca45"
}

# Outbound traffic
import {
  to = aws_vpc_security_group_egress_rule.all
  id = "sgr-04702c2c218c7b58d"
}

import {
  to = aws_ecr_repository.backend
  id = "techops-backend"
}

import {
  to = aws_ecr_repository.frontend
  id = "techops-frontend"
}

import {
  to = aws_ecr_lifecycle_policy.backend
  id = "techops-backend"
}

import {
  to = aws_ecr_lifecycle_policy.frontend
  id = "techops-frontend"
}

import {
  to = aws_s3_bucket.backups
  id = "techops-db-backups-797601398239"
}

import {
  to = aws_s3_bucket_versioning.backups
  id = "techops-db-backups-797601398239"
}

import {
  to = aws_s3_bucket_server_side_encryption_configuration.backups
  id = "techops-db-backups-797601398239"
}

import {
  to = aws_s3_bucket_public_access_block.backups
  id = "techops-db-backups-797601398239"
}

import {
  to = aws_s3_bucket_ownership_controls.backups
  id = "techops-db-backups-797601398239"
}